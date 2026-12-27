package ai.matchverse.careers

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.util.Xml
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import java.security.MessageDigest
import java.util.Calendar
import java.util.zip.ZipFile
import org.xmlpull.v1.XmlPullParser

class MatchToolsPackage : ReactPackage {
 override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(MatchTools(context))
 override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
class MatchTools(private val context:ReactApplicationContext): ReactContextBaseJavaModule(context) {
 override fun getName()="MatchTools"

 private fun sha256Hex(bytes: ByteArray): String =
  MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

 @Suppress("DEPRECATION")
 private fun certDigests(info: PackageInfo): Set<String> {
  if (Build.VERSION.SDK_INT >= 28) {
   val si = info.signingInfo ?: return emptySet()
   val signers = if (si.hasMultipleSigners()) si.apkContentsSigners else (si.signingCertificateHistory ?: si.apkContentsSigners)
   if (signers != null && signers.isNotEmpty()) {
    return signers.map { sha256Hex(it.toByteArray()) }.toSet()
   }
  }
  return info.signatures?.map { sha256Hex(it.toByteArray()) }?.toSet() ?: emptySet()
 }

 @Suppress("DEPRECATION")
 private fun pkgVersionCode(info: PackageInfo): Long =
  if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

 @Suppress("DEPRECATION")
 @ReactMethod fun confirmUpdate(path:String,hash:String,code:Int,uri:String,p:Promise){
  Thread {
   try {
    val f=File(java.net.URI(path)).canonicalFile
    if (!f.exists() || f.length() <= 0L) return@Thread p.reject("FILE_NOT_FOUND","Downloaded APK file is missing. Tap Retry Update.")
    if (f.parentFile!=context.cacheDir.canonicalFile || f.name!="mv-$code.apk")
     return@Thread p.reject("INVALID_PATH","Update file location could not be verified.")

    val md=MessageDigest.getInstance("SHA-256")
    f.inputStream().use { input ->
     val buf=ByteArray(65536)
     while(true){val n=input.read(buf);if(n<0)break;md.update(buf,0,n)}
    }
    val actualHash=md.digest().joinToString(""){"%02x".format(it)}
    if (!actualHash.equals(hash,true))
     return@Thread p.reject("CHECKSUM_MISMATCH","Downloaded APK failed SHA-256 verification. Tap Retry Update.")

    val pm=context.packageManager
    val flags=if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val apk=pm.getPackageArchiveInfo(f.path,flags)
     ?: return@Thread p.reject("ARCHIVE_INVALID","Downloaded APK could not be parsed by Android.")
    val self=pm.getPackageInfo(context.packageName,flags)
    if (apk.packageName!=context.packageName)
     return@Thread p.reject("PACKAGE_MISMATCH","Update package ID does not match this app.")
    val apkCode=pkgVersionCode(apk)
    val selfCode=pkgVersionCode(self)
    if (apkCode!=code.toLong() || apkCode<=selfCode)
     return@Thread p.reject("VERSION_NOT_NEWER","Update build $apkCode is not newer than installed build $selfCode.")

    val apkCerts=certDigests(apk)
    val selfCerts=certDigests(self)
    if (apkCerts.isEmpty() || selfCerts.isEmpty() || apkCerts.intersect(selfCerts).isEmpty())
     return@Thread p.reject("SIGNATURE_MISMATCH","Signing certificate does not match the installed app. Cannot upgrade in place.")

    if (Build.VERSION.SDK_INT >= 26 && !pm.canRequestPackageInstalls()) {
     val permIntent=Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
     context.startActivity(permIntent)
     return@Thread p.reject("INSTALL_PERMISSION_REQUIRED","Allow \"Install unknown apps\" for MatchVerse, then tap Update Now again.")
    }

    val target=Uri.parse(uri)
    if (target.scheme!="content" || (target.lastPathSegment!=f.name && target.path?.endsWith("/${f.name}")!=true))
     return@Thread p.reject("INVALID_URI","Could not create a secure install URI for the APK.")

    val intent=Intent(Intent.ACTION_VIEW)
     .setDataAndType(target,"application/vnd.android.package-archive")
     .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
    p.resolve(true)
   }catch(e:Exception){p.reject("UPDATE_FAILED",e.message?.take(140) ?: "Android update check failed.")}
  }.start()
 }
 @ReactMethod fun pick(time:Boolean,initial:Double,p:Promise){
  val a=context.currentActivity ?: return p.reject("NO_ACTIVITY","Open this screen again")
  a.runOnUiThread {
   val c=Calendar.getInstance().apply { timeInMillis=initial.toLong() }
   if(time){
    TimePickerDialog(a,{_,h,m->c.set(Calendar.HOUR_OF_DAY,h);c.set(Calendar.MINUTE,m);p.resolve(c.timeInMillis.toDouble())},c.get(Calendar.HOUR_OF_DAY),c.get(Calendar.MINUTE),false).apply{setOnCancelListener{p.resolve(null)}}.show()
   }else{
    DatePickerDialog(a,{_,y,m,d->c.set(y,m,d);p.resolve(c.timeInMillis.toDouble())},c.get(Calendar.YEAR),c.get(Calendar.MONTH),c.get(Calendar.DAY_OF_MONTH)).apply{setOnCancelListener{p.resolve(null)}}.show()
   }
  }
 }
 @ReactMethod fun extract(uri:String,docx:Boolean,p:Promise){
  Thread {
   try{
    val file=File(java.net.URI(uri)).canonicalFile
    require(file.path.startsWith(context.cacheDir.canonicalPath+File.separator)&&file.length() in 1L..5242880L)
    val out=StringBuilder()
    if(docx){
     ZipFile(file).use { zip ->
      val entry=zip.getEntry("word/document.xml") ?: error("Missing document")
      require(entry.size in 1L..8388608L)
      zip.getInputStream(entry).use { stream ->
       val xml=Xml.newPullParser()
       xml.setInput(stream,null)
       while(xml.next()!=XmlPullParser.END_DOCUMENT && out.length<100000){
        if(xml.eventType==XmlPullParser.START_TAG&&xml.name=="t")out.append(xml.nextText())
        if(xml.eventType==XmlPullParser.END_TAG&&xml.name=="p")out.appendLine()
       }
      }
     }
    }else{
     val reader=TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
     try{
      ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY).use {fd->
       PdfRenderer(fd).use {pdf->
        require(pdf.pageCount in 1..12)
        for(i in 0 until pdf.pageCount)pdf.openPage(i).use {page->
         val scale=2000.0/maxOf(page.width,page.height)
         val image=Bitmap.createBitmap((page.width*scale).toInt(),(page.height*scale).toInt(),Bitmap.Config.ARGB_8888)
         try{
          image.eraseColor(Color.WHITE)
          page.render(image,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          out.appendLine(Tasks.await(reader.process(InputImage.fromBitmap(image,0))).text)
         }finally{image.recycle()}
        }
       }
      }
     }finally{reader.close()}
    }
    p.resolve(out.toString().take(100000))
   }catch(e:Exception){p.reject("DOCUMENT","Unable to read this document. Use an unlocked PDF up to 12 pages, DOCX or TXT.")}
  }.start()
 }
}

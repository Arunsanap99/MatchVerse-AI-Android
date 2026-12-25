package ai.matchverse.careers

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.util.Xml
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import java.util.Calendar
import java.util.zip.ZipFile
import org.xmlpull.v1.XmlPullParser

class MatchToolsPackage : ReactPackage {
 override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(MatchTools(context))
 override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
class MatchTools(private val context:ReactApplicationContext): ReactContextBaseJavaModule(context) {
 override fun getName()="MatchTools"
 @ReactMethod fun confirmUpdate(path:String,hash:String,code:Int,uri:String,p:Promise){
  Thread {
   try {
    val f=File(java.net.URI(path)).canonicalFile
    require(f.parentFile==context.cacheDir.canonicalFile && f.name=="mv-$code.apk")
    val md=java.security.MessageDigest.getInstance("SHA-256")
    f.inputStream().use { input ->
     val buf=ByteArray(65536)
     while(true){val n=input.read(buf);if(n<0)break;md.update(buf,0,n)}
    }
    require(md.digest().joinToString(""){"%02x".format(it)}.equals(hash,true))
    val pm=context.packageManager
    val flags=android.content.pm.PackageManager.GET_SIGNATURES
    val apk=checkNotNull(pm.getPackageArchiveInfo(f.path,flags))
    val self=pm.getPackageInfo(context.packageName,flags)
    require(apk.packageName==context.packageName && apk.versionCode==code && code>self.versionCode)
    require(!apk.signatures.isNullOrEmpty() && apk.signatures.contentEquals(self.signatures))
    val target=android.net.Uri.parse(uri)
    require(target.scheme=="content" && target.lastPathSegment==f.name)
    val intent=android.content.Intent(android.content.Intent.ACTION_VIEW).setDataAndType(target,"application/vnd.android.package-archive").addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
    p.resolve(true)
   }catch(e:Exception){p.reject("UPDATE_FAILED","Android update check failed")}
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

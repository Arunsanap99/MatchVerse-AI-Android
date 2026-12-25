export const languages = ['English', 'Hindi', 'Hinglish', 'Marathi'];
export const paths = {
  resume: '/upload-resume',
  jobs: '/jobs',
  applications: '/applications',
  matches: '/matches',
  interview: '/interview-prep',
  login: '/help',
  support: '/help?ticket=1',
} as const;
export type Topic = keyof typeof paths;
export function intent(q: string, previous?: Topic): Topic {
  if (/otp|password|login|sign in|पासवर्ड|लॉगिन/i.test(q)) return 'login';
  if (/human|ticket|support|complaint|मदद|सहायता/i.test(q)) return 'support';
  if (/application|applied|status|अर्ज|आवेदन/i.test(q)) return 'applications';
  if (/match|gap|score|skill|स्कोर|कौशल्य|मॅच/i.test(q)) return 'matches';
  if (/resume|upload|cv\b|pdf|रिज्यूमे|अपलोड|रेझ्युमे/i.test(q)) return 'resume';
  if (/interview|मुलाखत|इंटरव्यू/i.test(q)) return 'interview';
  if (/job|role|hiring|intern|remote|opening|नोकरी|नौकरी/i.test(q)) return 'jobs';
  return /why|how|more|again|kyu|kaise|कैसे|कसे|पुन्हा/i.test(q) && previous ? previous : 'support';
}
const answers: Record<Topic, string[]> = {
  matches: [
    'Scores use analyzed skills, role, location and experience. Check missing skills in Learning.',
    'स्कोर कौशल, भूमिका, स्थान और अनुभव पर आधारित है। कमियाँ लर्निंग में देखें।',
    'Score skills, role, location aur experience se banta hai. Skill gaps Learning mein dekho.',
    'गुण कौशल्ये, भूमिका, ठिकाण व अनुभवावर आधारित आहेत. उणिवा लर्निंगमध्ये पहा.',
  ],
  jobs: [
    'Review jobs and apply only through the official employer link.',
    'नौकरी की जानकारी देखकर कंपनी की आधिकारिक लिंक से आवेदन करें।',
    'Jobs check karo aur official employer link se apply karo.',
    'नोकरीची माहिती पाहून कंपनीच्या अधिकृत लिंकवर अर्ज करा.',
  ],
  resume: [
    'Upload a readable resume and check extracted skills. Try a text PDF if scanning fails.',
    'स्पष्ट रिज़्यूमे अपलोड करें और कौशल जाँचें। स्कैन विफल हो तो टेक्स्ट PDF आज़माएँ।',
    'Readable resume upload karo aur skills check karo. Scan fail ho toh text PDF try karo.',
    'स्पष्ट रेझ्युमे अपलोड करून कौशल्ये तपासा. स्कॅन न झाल्यास मजकूर असलेली PDF वापरा.',
  ],
  applications: [
    'These are tracker entries. Confirm decisions with the employer.',
    'यह आपकी ट्रैकिंग सूची है। निर्णय की पुष्टि कंपनी से करें।',
    'Ye tracker entries hain. Final decision employer se confirm karo.',
    'या ट्रॅकरच्या नोंदी आहेत. निर्णयाची खात्री कंपनीकडून करा.',
  ],
  interview: [
    'Open Interview Prep to prepare questions and review reminders.',
    'प्रश्न और रिमाइंडर के लिए इंटरव्यू तैयारी खोलें।',
    'Questions aur reminders ke liye Interview Prep kholo.',
    'प्रश्न आणि स्मरणपत्रांसाठी Interview Prep उघडा.',
  ],
  login: [
    'Check spam and the newest email code. Never share your OTP.',
    'स्पैम और नया कोड जाँचें। OTP साझा न करें।',
    'Spam aur latest code check karo. OTP share mat karo.',
    'स्पॅम आणि सर्वात नवीन कोड तपासा. OTP शेअर करू नका.',
  ],
  support: [
    'I could not confirm that. Open a ticket for human support.',
    'पुष्टि नहीं हो सकी। सहायता के लिए टिकट खोलें।',
    'Confirm nahi hua. Support ticket kholo.',
    'खात्री झाली नाही. मदतीसाठी तिकीट उघडा.',
  ],
};
export const localReply = (topic: Topic, lang: number) => answers[topic][lang] || answers[topic][0];

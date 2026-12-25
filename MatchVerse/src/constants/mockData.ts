export const COLORS = {
  white: '#FFFFFF',
  canvas: '#F8FAFC',
  navy: '#0F172A',
  navyMuted: '#1E293B',
  blue: '#2563EB',
  blueSoft: '#EFF6FF',
  blueBorder: '#BFDBFE',
  teal: '#14B8A6',
  slate: '#F1F5F9',
  slateBorder: '#DFE4EB',
  slateText: '#586579',
  slateDark: '#475569',
  greenBg: '#DEF7EC',
  greenText: '#15803D',
  amberBg: '#FEF3C7',
  amberText: '#B45309',
  redText: '#DC2626',
  redBg: '#FEE2E2',
} as const;

export const VERSION = 'v2.4.0';

export type CompanyKey = 'google' | 'stripe' | 'airbnb' | 'notion' | 'linear' | 'dropbox';
export const FAQS = [
  {
    q: 'How can I report a fake job?',
    a: 'Open the listing and select Report this job. Describe what looks suspicious without sharing passwords or payment details.',
  },
  {
    q: 'Where are my support replies?',
    a: 'Sign in and open Help. Refresh My requests and select your ticket to read replies.',
  },
  {
    q: 'How do I prepare for an interview?',
    a: 'Open Interview Preparation and enter your target role. Generate practice questions and tap a question to see its suggested answer.',
  },
  {
    q: 'How do email alerts work?',
    a: 'Email requires a verified mail service and your permission in Job Alerts. In-app notifications work separately.',
  },
  {
    q: 'How does job matching work?',
    a: 'Scores use skill overlap, experience, role and location preferences. A score is not an offer or a hiring probability.',
  },
  {
    q: 'How do I update resume skills?',
    a: 'Upload a file from Profile or edit Skills directly. Review extracted skills before relying on recommendations.',
  },
  {
    q: 'How do applications work?',
    a: 'Apply on the employer?s website. Confirm submission in MatchVerse to track the application.',
  },
  {
    q: 'What are my account privacy controls?',
    a: 'Profile and resume records are scoped to your account. You decide what to submit to an employer.',
  },
  {
    q: 'How do I accept offers?',
    a: 'Confirm terms and sign directly with the employer. You can record the offer in application notes.',
  },
];

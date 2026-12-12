// Everything on the public landing page that the team may need to change.
// An empty URL hides its button or section.

/** Google Drive preview URL, e.g. https://drive.google.com/file/d/<id>/preview */
export const LANDING_VIDEO_URL: string = '';
export const APK_DOWNLOAD_URL: string =
  'https://github.com/gehleegian/smart-aqua-pro-v1/releases/download/apk-v1.0.0-2/SmartAquaPro-v1.0.0.apk';
export const MANUAL_URL: string = '';
export const APK_VERSION = 'v1.0.0 (build 2)';

export const PROJECT_NAME = 'SmartAqua Pro';
export const SCHOOL = 'Davao del Norte State College — Institute of Computing';

export const CONTACT = {
  location: 'Davao del Norte State College, Panabo City',
  email: 'smartaqua.pro@dnsc.edu.ph',
  phone: '09912879123',
};

export const TEAM_MEMBERS = [
  { name: 'Dennis Mark L. Jamero', role: 'Lead Developer', initials: 'DM' },
  { name: 'Wendyl Ziv S. Arellano', role: 'Backend Developer', initials: 'WA' },
  { name: 'Gian Carlo R. Marin', role: 'IoT & Hardware', initials: 'GM' },
];

export const NAV_LINKS = [
  { id: 'home', label: 'Home' },
  { id: 'features', label: 'Features' },
  { id: 'about', label: 'About' },
  { id: 'objectives', label: 'Goals' },
  { id: 'screenshots', label: 'Screenshots' },
  ...(LANDING_VIDEO_URL ? [{ id: 'demo', label: 'Demo' }] : []),
  { id: 'requirements', label: 'Requirements' },
  { id: 'download', label: 'Download' },
  { id: 'manual', label: 'Manual' },
  { id: 'team', label: 'Team' },
  { id: 'contact', label: 'Contact' },
];

export const HERO_SCREENSHOT = { file: 'owner-dashboard', alt: 'Owner dashboard showing live tank readings and a critical warning' };

export const SCREENSHOT_GROUPS = [
  {
    role: 'Organization Owner',
    shots: [
      ['owner-dashboard', 'Dashboard: live readings and tank condition'],
      ['owner-monitoring', 'Tank monitoring: a critical temperature reading'],
      ['owner-datalogs', 'History charts'],
      ['owner-alerts', 'Alerts'],
      ['owner-notifications', 'Notifications inbox'],
      ['owner-recommendations', 'Rule-based recommendations'],
      ['owner-control', 'Device control: feeder, light and filter'],
      ['owner-automation', 'Automation schedules'],
      ['owner-reports', 'Reports'],
      ['owner-audit', 'Activity logs'],
      ['owner-team', 'Team management'],
    ],
  },
  {
    role: 'Caretaker',
    shots: [
      ['caretaker-dashboard', 'Dashboard for an assigned tank'],
      ['caretaker-monitoring', 'Tank monitoring'],
      ['caretaker-alerts', 'Alerts'],
      ['caretaker-recommendations', 'Recommendations and current insights'],
    ],
  },
  {
    role: 'Platform Admin',
    shots: [
      ['admin-dashboard', 'System overview'],
      ['admin-organizations', 'Organizations and account creation'],
      ['admin-device-inventory', 'Device inventory'],
      ['admin-rules', 'Rules and species editor'],
      ['admin-admin-audit', 'Activity logs across organizations'],
    ],
  },
];

export const SYSTEM_REQUIREMENTS = [
  {
    title: 'Web app',
    items: ['Current Chrome, Edge, Firefox or Safari', 'Internet connection', '4 GB RAM or more recommended'],
  },
  {
    title: 'Android app',
    items: ['Android 7.0 (API 24) or newer; built for Android 16 (API 36)', '3 GB RAM or more recommended', 'About 140 MB download; keep 400 MB of storage free', 'Internet connection'],
  },
  {
    title: 'Hardware',
    items: ['SmartAqua ESP32 device with its sensors', '2.4 GHz Wi-Fi with internet access', 'Continuous power supply'],
  },
];

export const INSTALL_STEPS = [
  'Download the APK on your Android phone.',
  'When Android asks, allow your browser or file manager to install unknown apps.',
  'Open the downloaded APK file.',
  'Tap Install and wait for it to finish.',
  'Open SmartAqua Pro and sign in.',
];

export const TROUBLESHOOTING = [
  { problem: "I can't log in", fix: 'Check your email and password, or use "Forgot password?" on the login screen.' },
  { problem: 'The email never arrived', fix: 'Check your spam folder, then use the resend option on the login screen.' },
  { problem: 'My device shows offline', fix: 'Check that the device has power and that your Wi-Fi has internet access. Restart the device and wait about a minute.' },
  { problem: 'My temporary password expired', fix: 'Ask the person who created your account (owner or platform admin) to resend a temporary password.' },
];

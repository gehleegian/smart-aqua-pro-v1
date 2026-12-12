import {
  Activity,
  ArrowRight,
  Bell,
  BarChart3,
  Building2,
  Cpu,
  FlaskConical,
  Home,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  Smartphone,
  Waves,
  Zap,
} from 'lucide-react';
import Image from 'next/image';
import UnderwaterBackground from '../components/ui/UnderwaterBackground';
import { feedLandingFish, LandingAquarium } from '../components/landing/LandingAquarium';
import LandingSections, { ApkButton } from '../components/landing/LandingSections';
import { CONTACT, HERO_SCREENSHOT, MANUAL_URL, NAV_LINKS, PROJECT_NAME, SCHOOL, TEAM_MEMBERS } from '../config/landing';

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-300';
const navLinkClassName = `rounded text-sm text-slate-200 transition-colors hover:text-white ${focusRing}`;
const glassCardClassName =
  'rounded-2xl border border-teal-100/10 bg-slate-950/80 shadow-lg shadow-slate-950/20 backdrop-blur-sm transition-colors hover:border-teal-200/30';
const primaryButtonClassName = `inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 font-semibold text-white transition-colors hover:bg-teal-500 ${focusRing}`;
const fieldClassName =
  'w-full rounded-lg border border-slate-600/50 bg-slate-950/45 px-4 py-2.5 text-sm text-slate-50 placeholder-slate-400 focus:border-teal-300 focus:outline-2 focus:outline-offset-1 focus:outline-teal-300/60';

function BrandMark() {
  return (
    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-600">
      <Waves className="h-5 w-5 text-teal-950" aria-hidden="true" />
    </div>
  );
}

function SectionHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="mx-auto mb-12 max-w-2xl text-center">
      <p className="mb-3 text-sm font-semibold text-teal-200">{eyebrow}</p>
      <h2 className="text-3xl font-bold tracking-tight text-white md:text-4xl">{title}</h2>
      {description && <p className="mt-4 leading-relaxed text-slate-200">{description}</p>}
    </div>
  );
}

export default function Landing({ onGetStarted }: { onGetStarted: () => void }) {
  return (
    <div className="relative min-h-screen overflow-x-clip bg-black">
      <UnderwaterBackground descendOnScroll />
      <LandingAquarium />

      <nav aria-label="Main" className="fixed inset-x-0 top-0 z-50 px-4 pt-4">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between rounded-xl border border-slate-700 bg-slate-900/90 px-3 md:px-4">
          <a href="#home" className={`flex items-center gap-3 rounded-lg ${focusRing}`}>
            <BrandMark />
            <span className="text-base font-bold text-white">
              SmartAqua <span className="text-teal-200">Pro</span>
            </span>
          </a>
          <div className="flex items-center gap-2 sm:gap-4">
            <div className="hidden items-center gap-3 xl:flex">
              {NAV_LINKS.map((link) => <a key={link.id} href={`#${link.id}`} className={navLinkClassName}>{link.label}</a>)}
            </div>
            <details className="relative xl:hidden">
              <summary className={`cursor-pointer list-none rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-100 ${focusRing}`}>Menu</summary>
              <div
                className="absolute right-0 mt-3 flex w-44 flex-col gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                {NAV_LINKS.map((link) => <a key={link.id} href={`#${link.id}`} className={navLinkClassName}>{link.label}</a>)}
              </div>
            </details>
            <span className="hidden sm:block"><ApkButton className="px-3 py-2 text-sm" /></span>
            <button
              type="button"
              onClick={onGetStarted}
              className={`${primaryButtonClassName} px-4 py-2 text-sm`}
            >
              Login
            </button>
          </div>
        </div>
      </nav>

      <main className="relative z-10">
        <section id="home" className="scroll-mt-24 px-4 pb-20 pt-32 sm:px-6 md:min-h-screen md:pt-40">
          <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-14 lg:grid-cols-2">
            <div>
              <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-teal-200/25 bg-slate-950/50 px-4 py-1.5 text-xs font-medium text-teal-100">
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                IoT-Based Aquarium Management System
              </div>
              <h1 className="mb-6 text-4xl font-bold leading-[1.08] tracking-tight text-white [text-shadow:0_2px_24px_rgba(8,33,43,0.65)] sm:text-5xl xl:text-[3.5rem]">
                Smart Aquarium Monitoring, Automation & Management
              </h1>
              <p className="mb-8 max-w-xl text-lg leading-relaxed text-slate-100 [text-shadow:0_1px_12px_rgba(8,33,43,0.8)]">
                SmartAqua Pro is an IoT-based intelligent aquarium monitoring, automation, and management system that provides real-time monitoring, automated control, and centralized digital supervision of aquarium environments.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <ApkButton className="px-7 py-3.5 text-base shadow-lg shadow-teal-950/50" />
                <button
                  type="button"
                  onClick={onGetStarted}
                  className={`${primaryButtonClassName} px-6 py-3 text-sm`}
                >
                  Get Started <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
                <a
                  href="#features"
                  className={`rounded-lg border border-teal-100/20 bg-slate-950/45 px-6 py-3 text-sm font-semibold text-slate-50 transition-colors hover:bg-slate-900/70 ${focusRing}`}
                >
                  Learn More
                </a>
              </div>
              <dl className="mt-10 grid max-w-xl grid-cols-2 gap-px overflow-hidden rounded-xl border border-teal-100/10 bg-teal-100/10 sm:grid-cols-4">
                {[
                  { value: '2', label: 'Demo Aquariums' },
                  { value: '5', label: 'Sensors' },
                  { value: '3', label: 'Equipment Controls' },
                  { value: '3', label: 'User Roles' },
                ].map((stat) => (
                  <div key={stat.label} className="bg-slate-950/70 px-4 py-3">
                    <dd className="text-xl font-bold text-white">{stat.value}</dd>
                    <dt className="mt-0.5 text-xs text-slate-300">{stat.label}</dt>
                  </div>
                ))}
              </dl>
            </div>

            <div className="w-full">
              <Image
                src={`/landing/${HERO_SCREENSHOT.file}.webp`}
                alt={HERO_SCREENSHOT.alt}
                width={1440}
                height={900}
                sizes="(min-width: 1024px) 560px, 100vw"
                loading="eager"
                className="h-auto w-full rounded-xl border border-teal-100/20 shadow-2xl shadow-slate-950/50"
              />
              <p className="mt-4 text-center text-xs text-slate-100 [text-shadow:0_1px_8px_rgba(8,33,43,0.9)]">
                Screenshot with demo data. Tap the water to feed the fish, or{' '}
                <button type="button" onClick={() => feedLandingFish()} className={`rounded font-semibold text-teal-200 underline underline-offset-2 ${focusRing}`}>drop food</button>.
              </p>
            </div>
          </div>
        </section>

        <section id="features" className="scroll-mt-24 px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <SectionHeading
              eyebrow="Platform"
              title="Key Features"
              description="Everything you need to monitor, automate, and manage your aquarium ecosystem."
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {[
                { icon: Activity, title: 'Real-time Monitoring', desc: 'Track temperature, water level, water purity (TDS level), and pH in real-time with live sensor data.' },
                { icon: Cpu, title: 'Intelligent Automation', desc: 'Rule-based automation for feeding, lighting, and filtration with bioload-based fish classification.' },
                { icon: Bell, title: 'Alert & Notification', desc: 'Instant warnings for abnormal conditions, system risks, and power outage detection.' },
                { icon: BarChart3, title: 'Data Logging & Reports', desc: 'Historical data analysis, interactive charts, and exportable CSV reports for long-term management.' },
                { icon: ShieldCheck, title: 'User Management', desc: 'Role-based access control for Platform Admins, Organization Owners, and Caretakers.' },
                { icon: Smartphone, title: 'Mobile Accessible', desc: 'Monitor and control your aquariums anytime, anywhere through web and mobile.' },
              ].map((feature) => {
                const Icon = feature.icon;

                return (
                  <div key={feature.title} className={`${glassCardClassName} p-6`}>
                    <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-lg bg-teal-500/15 ring-1 ring-teal-300/25">
                      <Icon className="h-5 w-5 text-teal-200" aria-hidden="true" />
                    </div>
                    <h3 className="mb-2 text-lg font-semibold text-white">{feature.title}</h3>
                    <p className="text-sm leading-relaxed text-slate-200">{feature.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section id="about" className="scroll-mt-24 px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <SectionHeading eyebrow="Why SmartAqua" title="About the Project" />
            <div className="mx-auto mb-10 max-w-3xl space-y-5 text-center leading-relaxed text-slate-100">
              <p>Aquarium management requires continuous monitoring of environmental conditions such as water temperature, water level, water purity (TDS level), lighting, and feeding schedules to maintain a stable and healthy aquatic ecosystem.</p>
              <p>SmartAqua Pro addresses these challenges by integrating IoT-based sensing, rule-based automation, real-time alerts, and digital record management into a single platform.</p>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {[
                { icon: Home, title: 'Home Aquariums', desc: 'Help hobbyists monitor water conditions, automate feeding and lighting, and reduce risks.' },
                { icon: Building2, title: 'Schools & Facilities', desc: 'Assist schools in maintaining aquarium stability and reducing manual care dependency.' },
                { icon: FlaskConical, title: 'Research & Labs', desc: 'Support research with data logging, historical analysis, and long-term management.' },
              ].map((audience) => {
                const Icon = audience.icon;

                return (
                  <div key={audience.title} className={`${glassCardClassName} p-6`}>
                    <Icon className="mb-4 h-6 w-6 text-teal-200" aria-hidden="true" />
                    <h3 className="mb-2 font-semibold text-white">{audience.title}</h3>
                    <p className="text-sm leading-relaxed text-slate-200">{audience.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section id="objectives" className="scroll-mt-24 px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-4xl">
            <SectionHeading eyebrow="Goals" title="Project Objectives" />
            <ol className="overflow-hidden rounded-2xl border border-teal-100/10 bg-slate-950/55">
              {[
                { num: '01', text: 'Develop an IoT-based data collection and monitoring system that gathers real-time aquarium parameters such as temperature, water level, and water purity (TDS level).' },
                { num: '02', text: 'Design and implement rule-based intelligent automation for feeding, lighting, and filtration using predefined thresholds, conditions, schedules, and bioload-based fish classification.' },
                { num: '03', text: 'Develop a centralized monitoring platform (web and mobile application) for real-time monitoring, remote control, user management, and improved accessibility.' },
                { num: '04', text: 'Integrate an alert and notification system that provides real-time warnings for abnormal conditions, system risks, and power outages.' },
                { num: '05', text: 'Implement data logging, historical analysis, and reporting features to support system evaluation, decision-making, and long-term aquarium management.' },
              ].map((objective) => (
                <li key={objective.num} className="flex items-start gap-4 border-b border-teal-100/10 p-5 last:border-b-0 sm:gap-6 sm:p-6">
                  <span className="flex-shrink-0 text-sm font-bold text-teal-200">{objective.num}</span>
                  <p className="text-sm leading-relaxed text-slate-100">{objective.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <LandingSections onOpenApp={onGetStarted} />

        <section id="team" className="scroll-mt-24 px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-4xl">
            <SectionHeading
              eyebrow="The people"
              title="Development Team"
              description={`BS Information Technology • ${SCHOOL}`}
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {TEAM_MEMBERS.map((member) => (
                <div key={member.name} className={`${glassCardClassName} p-6 text-center`}>
                  <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-teal-500/20 ring-1 ring-teal-300/30">
                    <span className="text-lg font-bold text-white">{member.initials}</span>
                  </div>
                  <h3 className="font-semibold text-white">{member.name}</h3>
                  <p className="mt-1 text-sm text-teal-200">{member.role}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="contact" className="scroll-mt-24 px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-5xl">
            <SectionHeading
              eyebrow="Contact"
              title="Contact Us"
              description="Have questions? Get in touch with the SmartAqua Pro team."
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className={`${glassCardClassName} space-y-6 p-6`}>
                {[
                  { icon: MapPin, title: 'Location', value: CONTACT.location },
                  { icon: Mail, title: 'Email', value: CONTACT.email },
                  { icon: Phone, title: 'Phone', value: CONTACT.phone },
                ].map((item) => {
                  const Icon = item.icon;

                  return (
                    <div key={item.title} className="flex items-start gap-4">
                      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-teal-500/15">
                        <Icon className="h-5 w-5 text-teal-200" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-medium text-white">{item.title}</h3>
                        <p className="break-words text-sm text-slate-200">{item.value}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className={`${glassCardClassName} p-6`}>
                <h3 className="mb-4 text-lg font-semibold text-white">Send a Message</h3>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const body = `${data.get('message')}\n\n${data.get('name')} (${data.get('email')})`;
                    window.location.href = `mailto:${CONTACT.email}?subject=${encodeURIComponent(`${PROJECT_NAME} inquiry`)}&body=${encodeURIComponent(body)}`;
                  }}
                >
                  <input name="name" required type="text" aria-label="Your Name" placeholder="Your Name" className={fieldClassName} />
                  <input name="email" required type="email" aria-label="Your Email" placeholder="Your Email" className={fieldClassName} />
                  <textarea name="message" required aria-label="Your Message" placeholder="Your Message" rows={4} className={`${fieldClassName} resize-none`} />
                  <button type="submit" className={`${primaryButtonClassName} w-full py-2.5 text-sm`}>
                    Send Message
                  </button>
                </form>
              </div>
            </div>
          </div>
        </section>

        <section className="px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-3xl rounded-2xl border border-teal-200/25 bg-slate-950/65 p-8 text-center shadow-xl shadow-slate-950/30 sm:p-12">
            <h2 className="mb-3 text-3xl font-bold tracking-tight text-white md:text-4xl">Ready to Get Started?</h2>
            <p className="mb-7 text-slate-200">Experience intelligent aquarium monitoring and automation with SmartAqua Pro.</p>
            <button
              type="button"
              onClick={onGetStarted}
              className={`${primaryButtonClassName} px-7 py-3 text-base`}
            >
              Launch Dashboard <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t border-teal-100/10 bg-slate-950/70 px-4 py-8 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-5 text-center">
          <div className="flex items-center justify-center gap-3">
            <BrandMark />
            <span className="text-sm text-slate-200">{PROJECT_NAME} © {new Date().getFullYear()}</span>
          </div>
          <div className="flex flex-wrap justify-center gap-x-5 gap-y-2">
            {NAV_LINKS.map((link) => <a key={link.id} href={`#${link.id}`} className={navLinkClassName}>{link.label}</a>)}
            <button type="button" onClick={onGetStarted} className={navLinkClassName}>Web app</button>
            {MANUAL_URL && <a href={MANUAL_URL} target="_blank" rel="noreferrer" className={navLinkClassName}>User manual</a>}
          </div>
          <p className="break-words text-sm text-slate-300">{CONTACT.email} • {CONTACT.phone}</p>
          <p className="text-xs text-slate-300">{SCHOOL} • BS Information Technology</p>
        </div>
      </footer>
    </div>
  );
}

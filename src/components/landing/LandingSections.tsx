import { useState } from 'react';
import Image from 'next/image';
import { ArrowRight, Download } from 'lucide-react';
import {
  APK_DOWNLOAD_URL, APK_VERSION, INSTALL_STEPS, LANDING_VIDEO_URL, MANUAL_URL,
  SCREENSHOT_GROUPS, SYSTEM_REQUIREMENTS, TROUBLESHOOTING,
} from '../../config/landing';

const card = 'rounded-2xl border border-teal-100/10 bg-slate-950/80 shadow-lg shadow-slate-950/20';
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-300';
const button = `inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-6 py-3 text-sm font-semibold text-white hover:bg-teal-500 ${focus}`;

/** Falls back to the download section until APK_DOWNLOAD_URL is set. */
export function ApkButton({ className }: { className: string }) {
  return (
    <a href={APK_DOWNLOAD_URL || '#download'} className={`inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 font-semibold text-white hover:bg-teal-500 ${focus} ${className}`}>
      <Download className="h-4 w-4" aria-hidden="true" /> Download APK
    </a>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 px-4 py-20 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <h2 className="mb-10 text-center text-3xl font-bold tracking-tight text-white md:text-4xl">{title}</h2>
        {children}
      </div>
    </section>
  );
}

function Screenshots() {
  const [role, setRole] = useState(SCREENSHOT_GROUPS[0].role);
  const group = SCREENSHOT_GROUPS.find((item) => item.role === role) ?? SCREENSHOT_GROUPS[0];
  return (
    <Section id="screenshots" title="Screenshots">
      <div role="group" aria-label="Choose a role" className="mb-6 flex flex-wrap justify-center gap-2">
        {SCREENSHOT_GROUPS.map((item) => (
          <button
            key={item.role}
            type="button"
            aria-pressed={item.role === role}
            onClick={() => setRole(item.role)}
            className={`rounded-lg border px-4 py-2 text-sm font-semibold ${focus} ${item.role === role ? 'border-teal-500 bg-teal-600 text-white' : 'border-teal-100/20 bg-slate-950/70 text-slate-100'}`}
          >
            {item.role}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {group.shots.map(([file, caption]) => (
          <figure key={file} className={`${card} overflow-hidden`}>
            <a href={`/landing/${file}.webp`} target="_blank" rel="noreferrer" className={`block ${focus}`}>
              <Image src={`/landing/${file}.webp`} alt={`${group.role}: ${caption}`} width={1440} height={900} sizes="(min-width: 1024px) 370px, (min-width: 768px) 50vw, 100vw" className="h-auto w-full" />
            </a>
            <figcaption className="p-3 text-sm text-slate-200">{caption}</figcaption>
          </figure>
        ))}
      </div>
    </Section>
  );
}

export default function LandingSections({ onOpenApp }: { onOpenApp: () => void }) {
  return (
    <>
      <Screenshots />

      {LANDING_VIDEO_URL && (
        <Section id="demo" title="Demo Video">
          <iframe src={LANDING_VIDEO_URL} title="SmartAqua Pro demo video" allow="autoplay; fullscreen" allowFullScreen className={`${card} aspect-video w-full`} />
        </Section>
      )}

      <Section id="requirements" title="System Requirements">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {SYSTEM_REQUIREMENTS.map((group) => (
            <div key={group.title} className={`${card} p-6`}>
              <h3 className="mb-3 font-semibold text-white">{group.title}</h3>
              <ul className="list-disc space-y-2 pl-5 text-sm text-slate-200">
                {group.items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </Section>

      <Section id="download" title="Download and Install">
        <div className={`${card} mx-auto max-w-3xl p-6 sm:p-8`}>
          <p className="mb-4 text-center text-sm text-slate-300">Android app {APK_VERSION}</p>
          {APK_DOWNLOAD_URL && <div className="mb-6 text-center"><ApkButton className="px-6 py-3 text-sm" /></div>}
          <ol className="mb-6 list-decimal space-y-2 pl-5 text-sm text-slate-100">
            {INSTALL_STEPS.map((step) => <li key={step}>{step}</li>)}
          </ol>
          <p className="mb-5 text-sm text-slate-200">After installing, open SmartAqua Pro from your app drawer and sign in. The same account works on the web app in any supported browser.</p>
          <div className="text-center">
            <button type="button" onClick={onOpenApp} className={button}>Open web app <ArrowRight className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        </div>
      </Section>

      <Section id="manual" title="User Manual and Help">
        <div className="mx-auto max-w-3xl">
          {MANUAL_URL && (
            <div className="mb-6 text-center">
              <a href={MANUAL_URL} target="_blank" rel="noreferrer" className={button}>Open the user manual</a>
            </div>
          )}
          <dl className={`${card} divide-y divide-teal-100/10`}>
            {TROUBLESHOOTING.map((item) => (
              <div key={item.problem} className="p-5">
                <dt className="font-semibold text-white">{item.problem}</dt>
                <dd className="mt-1 text-sm text-slate-200">{item.fix}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>
    </>
  );
}

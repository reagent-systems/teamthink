import type { Metadata } from "next";
import Link from "next/link";

const REPO = "https://github.com/Fourcher/potluck";
const LATEST = `${REPO}/releases/latest/download`;

export const metadata: Metadata = {
  title: "Download for Mac and Windows",
  description:
    "Run one large AI model across the computers you already own, using the Potluck desktop app.",
};

const downloads = [
  {
    os: "Mac",
    file: "Potluck-mac.dmg",
    requires: "macOS 14 or later. Apple Silicon and Intel.",
    install: "Open the file, drag Potluck to Applications, then open it.",
  },
  {
    os: "Windows",
    file: "Potluck-windows.exe",
    requires: "Windows 10 or 11.",
    install:
      "Open the file. If Windows says it protected your PC, click More info, then Run anyway. The app isn't signed for Windows yet.",
  },
];

export default function DownloadPage() {
  return (
    <main className="flex-1">
      <div className="mx-auto max-w-3xl px-6 py-16 sm:py-24">
        <Link href="/" className="text-sm text-accent-strong hover:underline">
          Back to TeamThink
        </Link>
        <h1 className="mt-6 font-display text-4xl leading-tight text-ink sm:text-5xl">
          Download the local version
        </h1>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-ink-muted">
          Potluck splits one AI model across your own computers, so together
          they can run a model that&apos;s too big for any one of them. You
          don&apos;t need an account.
        </p>

        <section className="mt-10 grid gap-4 sm:grid-cols-2">
          {downloads.map((d) => (
            <div
              key={d.os}
              className="flex flex-col rounded-2xl border border-border bg-surface p-6"
            >
              <h2 className="font-display text-xl text-ink">{d.os}</h2>
              <p className="mt-2 text-sm text-ink-muted">{d.requires}</p>
              <p className="mt-2 mb-5 text-sm text-ink-muted">{d.install}</p>
              <a
                href={`${LATEST}/${d.file}`}
                className="mt-auto inline-flex h-12 w-full items-center justify-center rounded-2xl bg-accent px-6 text-base font-medium text-on-accent shadow-sm transition-colors hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              >
                Download for {d.os}
              </a>
            </div>
          ))}
        </section>

        <p className="mt-8 text-sm text-ink-muted">
          Potluck is a separate open-source project made by{" "}
          <a href={REPO} className="text-accent-strong hover:underline">
            Fourcher
          </a>{" "}
          and released under the MIT license. These buttons download the latest
          release from its GitHub page. It doesn&apos;t connect to TeamThink
          browser sessions.
        </p>
      </div>
    </main>
  );
}

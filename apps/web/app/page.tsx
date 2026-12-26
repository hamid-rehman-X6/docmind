import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  Library,
  ScanText,
  Quote,
  ShieldCheck,
  TextSearch,
  PanelLeft,
  MessageSquare,
  FileText,
} from 'lucide-react';
import { Brand } from '@/components/ui/base';
import { SourceCard } from '@/components/ui/source';
export default function Landing() {
  return (
    <main id="main" className="landing">
      <nav>
        <Brand />
        <div className="navlinks">
          <a href="#features">Features</a>
          <a href="#workflow">How it works</a>
          <a href="#security">Security</a>
        </div>
        <div className="row">
          <Link href="/login" prefetch={false}>
            Log in
          </Link>
          <Link className="btn primary" href="/register" prefetch={false}>
            Get started <ArrowUpRight size={15} />
          </Link>
        </div>
      </nav>
      <section className="hero">
        <div className="heroCopy">
          <h1>
            Your documents,
            <br />
            in conversation.
          </h1>
          <p>
            Ask a question across your workspace. Get a clear answer with a citation you can follow
            back to the page.
          </p>
          <div className="row">
            <Link className="btn primary" href="/register" prefetch={false}>
              Create workspace <ArrowRight size={17} />
            </Link>
            <a className="btn" href="#workflow">
              How it works
            </a>
          </div>
        </div>
        <figure className="preview">
          <div className="windowbar">
            <PanelLeft size={16} /> Research workspace <span>/</span> Chat
          </div>
          <div className="previewbody">
            <div className="rail">
              <Library />
              <MessageSquare />
              <FileText />
            </div>
            <div className="previewthread">
              <span className="eyeline">Workspace chat</span>
              <h2>Launch brief</h2>
              <p className="bubble">What comes first in the rollout?</p>
              <div className="assist">
                <Quote size={17} /> DocMind
              </div>
              <p>
                The pilot begins with the research team. Feedback from the first cohort shapes the
                wider launch. <sup>[1]</sup>
              </p>
              <SourceCard
                filename="Launch brief.pdf"
                page={3}
                snippet="Start with a research pilot before expanding access to the full organization."
              />
            </div>
          </div>
        </figure>
      </section>
      <section id="features">
        <h2>A workspace built for reading closely.</h2>
        <div className="grid3">
          {[
            [
              Library,
              'Collect your sources',
              'Keep briefs, reports, and notes together in a searchable library.',
            ],
            [
              TextSearch,
              'Ask across files',
              'Use a single question to explore documents in context.',
            ],
            [
              Quote,
              'Follow the evidence',
              'Open the cited passage and check the answer for yourself.',
            ],
          ].map(([Icon, title, body]) => {
            const I = Icon as typeof Library;
            return (
              <article className="card" key={String(title)}>
                <I />
                <h3>{String(title)}</h3>
                <p>{String(body)}</p>
              </article>
            );
          })}
        </div>
      </section>
      <section id="workflow">
        <h2>From file to answer</h2>
        <div className="pipeline">
          <span>
            <FileText />
            Upload files
          </span>
          <ArrowRight />
          <span>
            <ScanText />
            Index passages
          </span>
          <ArrowRight />
          <span>
            <Quote />
            Read cited answers
          </span>
        </div>
      </section>
      <section id="security" className="security">
        <ShieldCheck />
        <div>
          <h2>Access follows your workspace.</h2>
          <p>Workspace roles control who can manage members and documents.</p>
        </div>
        <Link className="btn primary" href="/register" prefetch={false}>
          Create workspace
        </Link>
      </section>
      <footer>
        <Brand />
        <Link href="/login" prefetch={false}>
          Log in <ArrowUpRight size={14} />
        </Link>
      </footer>
    </main>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";

interface BlogPostLayoutProps {
  title: string;
  dateTime: string;
  dateLabel: string;
  readTime: string;
  children: ReactNode;
}

export function BlogPostLayout({
  title,
  dateTime,
  dateLabel,
  readTime,
  children,
}: BlogPostLayoutProps) {
  return (
    <article className="mx-auto max-w-3xl px-6 py-12 sm:py-16">
      <Link
        href="/blog"
        className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        &larr; Back to blog
      </Link>

      <header className="mt-6">
        <h1 className="text-3xl font-bold leading-tight tracking-tight sm:text-4xl">
          {title}
        </h1>
        <div className="mt-3 flex items-center gap-3 text-sm text-muted-foreground">
          <time dateTime={dateTime}>{dateLabel}</time>
          <span aria-hidden="true">&middot;</span>
          <span>{readTime}</span>
        </div>
      </header>

      <div className="mt-8 rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm">
        <p>
          <strong>Bonus Blog Post Submission</strong> &mdash;{" "}
          <a
            href="https://authorizedtoact.devpost.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4 hover:text-foreground"
          >
            Authorized to Act: Auth0 for AI Agents
          </a>
        </p>
      </div>

      <div className="mt-10 space-y-6 text-base leading-relaxed">{children}</div>
    </article>
  );
}

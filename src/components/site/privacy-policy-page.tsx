import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { privacyPolicy } from "@/content/privacy-policy";
import { AnalyticsPreferences } from "./production-analytics";
import styles from "./privacy-policy-page.module.css";

function Contents() {
  return (
    <ol className={styles.contentsList}>
      {privacyPolicy.sections.map((section) => (
        <li key={section.id}>
          <a href={`#${section.id}`}>
            <span className={styles.number} aria-hidden="true">{section.number.toString().padStart(2, "0")}</span>
            <span>{section.title}</span>
          </a>
        </li>
      ))}
    </ol>
  );
}

export function PrivacyPolicyPage() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>Legal</p>
        <h1>Privacy Policy</h1>
        <p className={styles.subtitle}>How we collect, use, and protect your information.</p>
        {(privacyPolicy.effectiveDate || privacyPolicy.updatedDate) && (
          <div className={styles.dates}>
            {privacyPolicy.effectiveDate && <p>Effective date: <span>{privacyPolicy.effectiveDate}</span></p>}
            {privacyPolicy.updatedDate && <p>Last updated: <span>{privacyPolicy.updatedDate}</span></p>}
          </div>
        )}
      </header>

      <div className={styles.layout}>
        <aside className={styles.sidebar}>
          <nav aria-label="Privacy policy sections" className={styles.desktopContents}>
            <h2 className={styles.contentsTitle}>On this page</h2>
            <Contents />
          </nav>
          <details className={styles.mobileContents}>
            <summary>On this page <span aria-hidden="true">15 sections</span></summary>
            <nav aria-label="Privacy policy sections"><Contents /></nav>
          </details>
        </aside>

        <article className={styles.article} aria-label="BumpAI privacy policy">
          {privacyPolicy.sections.map((section) => (
            <section key={section.id} id={section.id} aria-labelledby={`${section.id}-title`}>
              <h2 id={`${section.id}-title`}>
                <span>{section.number}.</span> {section.title}
              </h2>
              <div className={styles.prose}>
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    table: ({ children }) => (
                      <div className={styles.tableScroll} role="region" aria-label={`${section.title} table; scroll horizontally for more`} tabIndex={0}>
                        <table>{children}</table>
                      </div>
                    ),
                    th: ({ children }) => <th scope="col">{children}</th>,
                  }}
                >
                  {section.body}
                </ReactMarkdown>
              </div>
              {section.id === "section-8" && <AnalyticsPreferences />}
            </section>
          ))}
          <a className={styles.backToTop} href="#">Back to top ↑</a>
        </article>
      </div>
    </div>
  );
}

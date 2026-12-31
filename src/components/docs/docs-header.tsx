import styles from "./docs.module.css";

/** Shared docs page header: eyebrow pill + title + subtitle. */
export function DocsHeader({ pill, title, subtitle }: { pill: string; title: string; subtitle: string }) {
  return (
    <header className={styles.articleHeader}>
      <div className={styles.eyebrow}>{pill}</div>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  );
}

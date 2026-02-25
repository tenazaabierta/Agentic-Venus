"use client";

import { Lang } from "./useLanguage";

type Props = {
  lang: Lang;
  setLang: (lang: Lang) => void;
};

export function LanguageToggle({ lang, setLang }: Props) {
  return (
    <div className="lang-toggle" role="group" aria-label="language toggle">
      <button
        className={`lang-toggle__btn ${lang === "es" ? "is-active" : ""}`}
        type="button"
        onClick={() => setLang("es")}
      >
        ES
      </button>
      <button
        className={`lang-toggle__btn ${lang === "en" ? "is-active" : ""}`}
        type="button"
        onClick={() => setLang("en")}
      >
        EN
      </button>
    </div>
  );
}

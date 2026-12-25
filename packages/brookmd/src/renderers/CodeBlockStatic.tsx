import { highlight } from "../hi";
import { extractLang } from "../block-props";
import { decodeCodeText } from "../block-kind-props";

/**
 * The settled code block of ./CodeBlock.tsx for server rendering: the same
 * markup, produced in one synchronous pass with no hooks, so React's
 * `react-server` build can run it and swapping in the live renderer moves
 * nothing. test/server.test.ts holds the two to identical output.
 *
 * The one difference is that Copy is `disabled`: there is no script here to act
 * on it. The theme hides it but keeps its space; a page that wires up its own
 * handler enables the button and it appears.
 */
export function CodeBlockStatic({ html, code }: { html: string; code?: string }) {
  const lang = extractLang(html) || "text";
  const text = code ?? decodeCodeText(html);
  return (
    <div className="brook-code-block">
      <div className="brook-code-header">
        <span className="brook-code-lang">{lang}</span>
        <button type="button" className="brook-code-copy" aria-label="Copy code" aria-live="polite" disabled>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15V5a2 2 0 0 1 2-2h10" />
          </svg>
          <span>Copy</span>
        </button>
      </div>
      <div className="brook-code-body">
        {text ? (
          <pre tabIndex={0} role="region" aria-label={`${lang} code`}>
            {/* Safe: `highlight` escapes the source and adds only its own spans. */}
            <code dangerouslySetInnerHTML={{ __html: highlight(text, lang) }} />
          </pre>
        ) : (
          <div tabIndex={0} role="region" aria-label={`${lang} code`} dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
    </div>
  );
}

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function safeDialogueUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("#")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_PROTOCOLS.has(parsed.protocol) ? trimmed : "";
  } catch {
    return "";
  }
}

export function normalizeStreamingMarkdown(raw: string, isStreaming?: boolean): string {
  if (!isStreaming || !raw) return raw;
  const fenceMatches = raw.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    return `${raw}\n\`\`\``;
  }
  return raw;
}

function CodeBlock({
  language,
  code,
  paper = false,
}: {
  language: string;
  code: string;
  paper?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div
      style={{
        margin: "8px 0",
        borderRadius: 8,
        border: "1px solid var(--saios-line)",
        background: paper ? "#eee5d8" : "rgb(5 11 24 / 90%)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "5px 10px",
          background: paper ? "#e7ddcf" : "rgb(14 28 56 / 85%)",
          borderBottom: "1px solid var(--saios-line)",
          fontSize: 11,
          color: "var(--saios-muted)",
        }}
      >
        <span>{language || "code"}</span>
        <button
          type="button"
          aria-label={copied ? "已复制代码" : "复制代码"}
          onClick={() => void handleCopy()}
          className="saios-btn-ghost is-sm"
          style={{ height: 22, fontSize: 10.5, padding: "0 8px" }}
        >
          {copied ? (
            <>
              <Check size={11} /> 已复制
            </>
          ) : (
            <>
              <Copy size={11} /> 复制代码
            </>
          )}
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: "10px 12px",
          overflowX: "auto",
          fontSize: 12.5,
          lineHeight: 1.55,
          color: paper ? "#30251e" : "#e2eeff",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function DialogueMarkdown({
  content,
  isStreaming = false,
  variant = "dark",
}: {
  content: string;
  isStreaming?: boolean;
  variant?: "dark" | "paper";
}) {
  if (!content.trim()) {
    return null;
  }

  const normalized = normalizeStreamingMarkdown(content, isStreaming);
  const paper = variant === "paper";

  return (
    <div
      className="saios-dialogue-markdown"
      style={{
        lineHeight: 1.68,
        fontSize: 13.5,
        color: paper ? "#30251e" : "#e6f0ff",
        overflowWrap: "anywhere",
        wordBreak: "break-word",
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={safeDialogueUrlTransform}
        components={{
          h1: ({ children }) => (
            <h1 style={{ fontSize: 17, fontWeight: 700, margin: "12px 0 6px", color: paper ? "#26201b" : "#fff" }}>
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 style={{ fontSize: 15.5, fontWeight: 700, margin: "11px 0 5px", color: paper ? "#30251e" : "#f0f6ff" }}>
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 style={{ fontSize: 14, fontWeight: 700, margin: "9px 0 4px", color: paper ? "#514236" : "#dbeafe" }}>
              {children}
            </h3>
          ),
          p: ({ children }) => (
            <p style={{ margin: "6px 0", lineHeight: 1.68 }}>{children}</p>
          ),
          ul: ({ children }) => (
            <ul style={{ margin: "6px 0", paddingLeft: 20, listStyleType: "disc" }}>{children}</ul>
          ),
          ol: ({ children }) => (
            <ol style={{ margin: "6px 0", paddingLeft: 20, listStyleType: "decimal" }}>{children}</ol>
          ),
          li: ({ children }) => <li style={{ margin: "3px 0" }}>{children}</li>,
          blockquote: ({ children }) => (
            <blockquote
              style={{
                margin: "8px 0",
                padding: "4px 12px",
                borderLeft: `3px solid ${paper ? "#b2352b" : "#60a5fa"}`,
                background: paper ? "#f1e9dd" : "rgb(14 31 64 / 50%)",
                borderRadius: "0 6px 6px 0",
                color: paper ? "#62564b" : "#bfdbfe",
              }}
            >
              {children}
            </blockquote>
          ),
          hr: () => (
            <hr style={{ border: "none", borderTop: "1px solid var(--saios-line)", margin: "10px 0" }} />
          ),
          a: ({ href, children }) => {
            if (!href) {
              return <span style={{ color: "var(--saios-muted)" }}>{children}</span>;
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: paper ? "#315693" : "#7dd3fc", textDecoration: "underline", overflowWrap: "anywhere" }}
              >
                {children}
              </a>
            );
          },
          img: ({ alt }) => (
            <span
              className="saios-tag"
              style={{ fontSize: 11, color: "var(--saios-muted)" }}
            >
              [已屏蔽外部图片{alt ? `：${alt}` : ""}]
            </span>
          ),
          table: ({ children }) => (
            <div style={{ overflowX: "auto", maxWidth: "100%", margin: "8px 0" }}>
              <table
                style={{
                  borderCollapse: "collapse",
                  width: "100%",
                  fontSize: 12.5,
                  border: "1px solid var(--saios-line)",
                }}
              >
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th
              style={{
                padding: "6px 10px",
                border: "1px solid var(--saios-line)",
                background: paper ? "#e9e0d3" : "rgb(15 32 66 / 85%)",
                textAlign: "left",
                fontWeight: 600,
              }}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td style={{ padding: "6px 10px", border: "1px solid var(--saios-line)" }}>
              {children}
            </td>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const raw = String(children ?? "").replace(/\n$/, "");
            const match = /language-([^\s]+)/.exec(className || "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (isBlock) {
              return <CodeBlock language={match?.[1] ?? ""} code={raw} paper={paper} />;
            }
            return (
              <code
                style={{
                  padding: "1px 5px",
                  borderRadius: 4,
                  background: paper ? "#eee5d8" : "rgb(15 32 66 / 85%)",
                  border: paper ? "1px solid rgb(70 48 24 / 16%)" : "1px solid rgb(92 135 209 / 25%)",
                  fontSize: "0.9em",
                  color: paper ? "#4c6080" : "#93c5fd",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                }}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}

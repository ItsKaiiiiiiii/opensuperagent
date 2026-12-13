import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Lightweight markdown renderer for chat content (GFM-enabled). */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={`markdown ${className ?? ""}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  );
}

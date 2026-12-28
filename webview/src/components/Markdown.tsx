import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Markdown the way GitHub shows it: tables, task lists, strikethrough and bare links work. Wide tables scroll inside the message. */
export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        table: ({ node: _node, ...props }) => (
          <div className="table-wrap">
            <table {...props} />
          </div>
        ),
      }}
    >
      {children}
    </ReactMarkdown>
  );
}

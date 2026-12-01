import { useState } from "react";
import { Highlight } from "prism-react-renderer";
import { nightOwlGray } from "./codeBlockTheme";
import { ClipboardDocumentIcon, ClipboardDocumentCheckIcon } from "@heroicons/react/24/outline";
import Button from "../button/Button";

/**
 * Languages supported by prism-react-renderer
 */
type CodeBlockLanguageSupport =
    | "markup"
    | "html"
    | "xml"
    | "svg"
    | "mathml"
    | "ssml"
    | "atom"
    | "rss"
    | "css"
    | "clike"
    | "javascript"
    | "js"
    | "jsx"
    | "typescript"
    | "ts"
    | "tsx"
    | "coffeescript"
    | "coffee"
    | "actionscript"
    | "c"
    | "cpp"
    | "objc"
    | "objectivec"
    | "kotlin"
    | "kt"
    | "kts"
    | "swift"
    | "go"
    | "rust"
    | "python"
    | "py"
    | "sql"
    | "json"
    | "yaml"
    | "yml"
    | "markdown"
    | "md"
    | "graphql"
    | "regex"
    | "reason"
    | "flow"
    | "n4js"
    | "n4jsd"
    | "jsdoc"
    | "javadoclike"
    | "webmanifest"
    | "bash"
    | "shell"
    | "sh";

type CodeBlockProps = {
    code: string;
    language?: CodeBlockLanguageSupport;
    showCopyButton?: boolean;
    inlineButton?: boolean;
};

const CodeBlock = ({ code, language = 'markdown', showCopyButton = false, inlineButton = false }: CodeBlockProps) => {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err) {
            console.error("Failed to copy text:", err);
        }
    };

    return (
        <div className="relative bg-gray-900">
            {showCopyButton && (
                <Button
                    onClick={handleCopy}
                    buttonVariant="ghost"
                    buttonStyle={{ color: "gray", size: "xs" }}
                    className="absolute top-2 right-2"
                    aria-label={copied ? "Copied" : "Copy code"}
                    leftIcon={copied
                        ? <ClipboardDocumentCheckIcon className="w-4 h-4 text-green-600" />
                        : <ClipboardDocumentIcon className="w-4 h-4" />
                    }
                />
            )}

            <Highlight theme={nightOwlGray}code={code} language={language}>
                {({ style, tokens, getLineProps, getTokenProps }) => (
                    <pre
                        style={{
                            ...style,
                            margin: 0,
                            padding: "0.75rem",
                            paddingRight: !inlineButton && showCopyButton ? "3rem" : "0.75rem",
                            marginRight: showCopyButton ? "2rem" : "0rem",
                            borderRadius: "0.375rem",
                            fontSize: "0.8rem",
                            overflowX: "auto",
                        }}
                    >
                        {tokens.map((line, i) => (
                            <div key={i} {...getLineProps({ line })}>
                                {line.map((token, key) => (
                                    <span key={key} {...getTokenProps({ token })} />
                                ))}
                            </div>
                        ))}
                    </pre>
                )}
            </Highlight>
        </div>
    );
};

export default CodeBlock;

import React from "react";
import { Check, X } from "lucide-react";

export const CREDENTIAL_KIND_OPTIONS = [
    { value: "KIND_PASSWORD", label: "Password" },
    { value: "KIND_SSH_KEY", label: "SSH Key" },
];

export interface InlineCredentialEditorProps {
    principal: string;
    kind: string;
    secret: string;
    isSaving: boolean;
    error: string | null;
    testIdPrefix?: string;
    onPrincipalChange: (val: string) => void;
    onKindChange: (val: string) => void;
    onSecretChange: (val: string) => void;
    onSave: () => void;
    onCancel: () => void;
}

export const InlineCredentialEditor: React.FC<InlineCredentialEditorProps> = ({
    principal,
    kind,
    secret,
    isSaving,
    error,
    testIdPrefix = "ssh",
    onPrincipalChange,
    onKindChange,
    onSecretChange,
    onSave,
    onCancel,
}) => {
    const canSave = Boolean(principal.trim() && secret.trim() && !isSaving);

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (canSave) {
                onSave();
            }
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
        }
    };

    return (
        <div
            data-testid={`${testIdPrefix}-inline-credential-editor`}
            className="rounded-md bg-[#12151c] border border-purple-500/40 p-2.5 space-y-2"
        >
            <div className="grid grid-cols-2 gap-2">
                <input
                    type="text"
                    aria-label="New credential principal"
                    placeholder="Principal (e.g. root)"
                    value={principal}
                    onChange={(e) => onPrincipalChange(e.target.value)}
                    onKeyDown={handleInputKeyDown}
                    className="px-2 py-1 rounded bg-[#1a1f2b] border border-[#2f3647] text-xs font-mono text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                />
                <select
                    aria-label="New credential kind"
                    value={kind}
                    onChange={(e) => onKindChange(e.target.value)}
                    className="px-2 py-1 rounded bg-[#1a1f2b] border border-[#2f3647] text-xs text-gray-200 focus:outline-none focus:border-purple-500"
                >
                    {CREDENTIAL_KIND_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                            {opt.label}
                        </option>
                    ))}
                </select>
            </div>
            <input
                type="text"
                aria-label="New credential secret"
                placeholder={
                    kind === "KIND_SSH_KEY"
                        ? "-----BEGIN OPENSSH PRIVATE KEY-----"
                        : "Password or secret"
                }
                value={secret}
                onChange={(e) => onSecretChange(e.target.value)}
                onKeyDown={handleInputKeyDown}
                className="w-full px-2 py-1 rounded bg-[#1a1f2b] border border-[#2f3647] text-xs font-mono text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
            />
            {error && <div className="text-[11px] text-red-400">{error}</div>}
            <div className="flex items-center justify-end gap-1.5">
                <button
                    type="button"
                    onClick={onCancel}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
                >
                    <X className="w-3 h-3" />
                    Cancel
                </button>
                <button
                    type="button"
                    data-testid={`${testIdPrefix}-save-inline-credential`}
                    disabled={!canSave}
                    onClick={onSave}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-purple-700 hover:bg-purple-600 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium text-white transition-colors"
                >
                    <Check className="w-3 h-3" />
                    Save
                </button>
            </div>
        </div>
    );
};

export default InlineCredentialEditor;

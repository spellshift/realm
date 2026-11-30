import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { BookOpenIcon } from "@heroicons/react/24/outline";
import {
    ArrowRight,
    Minus,
    Plus,
    Search,
    Settings,
    X,
} from "lucide-react";
import { registerUserSymbolsFromCode } from "../utils/eldritchLsp";
import { ShellTomeItem } from "../hooks/useShellData";
import EldritchCodeEditor, {
    useResizableEditorHeight,
} from "./EldritchCodeEditor";
import ShellTooltip from "./ShellTooltip";
import {
    DEFAULT_RC_ALIASES_SCRIPT,
    DEFAULT_SHELL_FONT_SIZE,
    FALLBACK_ELDRITCH_TOMES,
    MAX_SHELL_FONT_SIZE,
    MIN_SHELL_FONT_SIZE,
    SHELL_FONT_SIZE_STORAGE_KEY,
    clampShellFontSize,
    formatTomeForComposer,
    loadRcEnabled,
    loadRcScript,
    loadShellFontSize,
    saveRcEnabled,
    saveRcScript,
    saveShellFontSize,
} from "./MultiLineComposer";

export interface SessionSettingsProps {
    isOpen: boolean;
    onToggle?: () => void;
    onClose?: () => void;
    disabled?: boolean;
    tomes?: ShellTomeItem[];
    rcCode?: string;
    onRcCodeChange?: (nextRcCode: string) => void;
    onRcChange?: (nextRcCode: string) => void;
    rcEnabled?: boolean;
    onRcEnabledChange?: (enabled: boolean) => void;
    fontSize?: number;
    onFontSizeChange?: (nextFontSize: number) => void;
}

interface SessionGeneralSettingsPanelProps {
    rcEnabled: boolean;
    onToggleRcEnabled: () => void;
    fontSize: number;
    onFontSizeChange: (nextSize: number) => void;
    onDecreaseFontSize: () => void;
    onIncreaseFontSize: () => void;
}

const SessionGeneralSettingsPanel: React.FC<SessionGeneralSettingsPanelProps> = ({
    rcEnabled,
    onToggleRcEnabled,
    fontSize,
    onFontSizeChange,
    onDecreaseFontSize,
    onIncreaseFontSize,
}) => {
    const [fontInputValue, setFontInputValue] = useState<string>(String(fontSize));

    useEffect(() => {
        setFontInputValue(String(fontSize));
    }, [fontSize]);

    const commitFontInput = () => {
        const trimmed = fontInputValue.trim();
        if (!trimmed) {
            setFontInputValue(String(fontSize));
            return;
        }
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) {
            setFontInputValue(String(fontSize));
            return;
        }
        const clamped = clampShellFontSize(parsed);
        onFontSizeChange(clamped);
        setFontInputValue(String(clamped));
    };

    return (
        <div
            data-testid="session-settings-right-panel"
            className="w-48 shrink-0 border-l border-gray-800 bg-gray-900 p-2.5 flex flex-col gap-2.5 text-xs text-gray-300"
        >
            <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-gray-400">Enable RC</span>
                <ShellTooltip
                    label={
                        rcEnabled
                            ? "RC enabled (click to disable)"
                            : "RC disabled (click to enable)"
                    }
                    placement="left"
                >
                    <button
                        type="button"
                        role="switch"
                        aria-checked={rcEnabled}
                        aria-label="Auto-run RC script on new shells"
                        data-testid="session-settings-rc-toggle"
                        onClick={onToggleRcEnabled}
                        className={`relative inline-flex h-4 w-7 shrink-0 cursor-pointer rounded-full border transition-colors ${
                            rcEnabled
                                ? "bg-purple-600 border-purple-500"
                                : "bg-gray-800 border-gray-700"
                        }`}
                    >
                        <span
                            className={`pointer-events-none inline-block h-3 w-3 transform rounded-full transition-transform mt-0.25 ${
                                rcEnabled
                                    ? "translate-x-3 bg-white"
                                    : "translate-x-0.5 bg-gray-400"
                            }`}
                        />
                    </button>
                </ShellTooltip>
            </div>

            <div className="flex items-center justify-between gap-2">
                <label
                    htmlFor="session-settings-font-input"
                    className="text-xs font-medium text-gray-400 shrink-0"
                >
                    Font Size
                </label>

                <div
                    data-testid="session-settings-font-size-control"
                    className="inline-flex items-stretch rounded-md border border-gray-700 bg-gray-800 overflow-hidden"
                >
                    <div className="flex items-center px-1.5 gap-0.5">
                        <input
                            id="session-settings-font-input"
                            data-testid="session-settings-font-size-input"
                            type="number"
                            min={MIN_SHELL_FONT_SIZE}
                            max={MAX_SHELL_FONT_SIZE}
                            aria-label="Font size in pixels"
                            value={fontInputValue}
                            onChange={(e) => {
                                const raw = e.target.value;
                                setFontInputValue(raw);
                                const parsed = Number(raw);
                                if (raw.trim() !== "" && Number.isFinite(parsed)) {
                                    if (
                                        parsed >= MIN_SHELL_FONT_SIZE &&
                                        parsed <= MAX_SHELL_FONT_SIZE
                                    ) {
                                        onFontSizeChange(parsed);
                                    }
                                }
                            }}
                            onBlur={commitFontInput}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitFontInput();
                                } else if (e.key === "Escape") {
                                    setFontInputValue(String(fontSize));
                                }
                            }}
                            className="w-8 bg-transparent text-right font-mono text-xs text-gray-100 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span
                            data-testid="session-settings-font-size-value"
                            className="font-mono text-[10px] text-gray-500 select-none"
                        >
                            px
                        </span>
                    </div>

                    <div className="flex flex-col border-l border-gray-700 w-5">
                        <ShellTooltip label={`Increase font size (${fontSize}px)`} placement="left">
                            <span className="flex flex-1">
                                <button
                                    type="button"
                                    data-testid="session-settings-font-increase"
                                    aria-label="Increase font size"
                                    disabled={fontSize >= MAX_SHELL_FONT_SIZE}
                                    onClick={onIncreaseFontSize}
                                    className="flex-1 flex items-center justify-center bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors border-b border-gray-700 py-0.5"
                                >
                                    <Plus className="w-2.5 h-2.5" />
                                </button>
                            </span>
                        </ShellTooltip>
                        <ShellTooltip label={`Decrease font size (${fontSize}px)`} placement="left">
                            <span className="flex flex-1">
                                <button
                                    type="button"
                                    data-testid="session-settings-font-decrease"
                                    aria-label="Decrease font size"
                                    disabled={fontSize <= MIN_SHELL_FONT_SIZE}
                                    onClick={onDecreaseFontSize}
                                    className="flex-1 flex items-center justify-center bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors py-0.5"
                                >
                                    <Minus className="w-2.5 h-2.5" />
                                </button>
                            </span>
                        </ShellTooltip>
                    </div>
                </div>
            </div>
        </div>
    );
};

interface RcInitialChooserProps {
    editorHeight: number;
    loadTomeButtonRef: React.RefObject<HTMLButtonElement>;
    tomePickerOpen: boolean;
    onToggleTomePicker: () => void;
    hasShellAliasesTome: boolean;
    onSetupShellAliases: () => void;
    onOpenCustomScript: () => void;
}

const RcInitialChooser: React.FC<RcInitialChooserProps> = ({
    editorHeight,
    loadTomeButtonRef,
    tomePickerOpen,
    onToggleTomePicker,
    hasShellAliasesTome,
    onSetupShellAliases,
    onOpenCustomScript,
}) => (
    <div
        data-testid="session-settings-initial-chooser"
        className="flex flex-col items-center justify-center gap-2.5 bg-[#0f1118] px-4 text-xs text-gray-300"
        style={{ height: `${editorHeight}px` }}
    >
        <div className="flex items-center gap-2.5">
            <button
                ref={loadTomeButtonRef}
                type="button"
                data-testid="session-settings-load-tome-button"
                aria-label="RC Tome"
                aria-expanded={tomePickerOpen}
                onClick={onToggleTomePicker}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs text-gray-200 font-medium transition-colors"
            >
                <BookOpenIcon className="w-4 h-4 text-gray-400" />
                <span>RC Tome</span>
            </button>

            {hasShellAliasesTome && (
                <button
                    type="button"
                    data-tour="shell-setup-aliases"
                    data-testid="session-settings-shell-aliases-setup"
                    onClick={onSetupShellAliases}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-purple-600 hover:bg-purple-500 border border-purple-500 text-xs text-white font-medium transition-colors"
                >
                    <span>Set Default Aliases</span>
                    <ArrowRight className="w-4 h-4" />
                </button>
            )}
        </div>

        <button
            type="button"
            data-testid="session-settings-custom-button"
            onClick={onOpenCustomScript}
            className="text-xs text-gray-400 hover:text-gray-200 transition-colors"
        >
            or custom
        </button>
    </div>
);

const SessionSettings: React.FC<SessionSettingsProps> = ({
    isOpen,
    onToggle,
    onClose,
    disabled = false,
    tomes,
    rcCode: controlledRcCode,
    onRcCodeChange,
    onRcChange,
    rcEnabled: controlledRcEnabled,
    onRcEnabledChange,
    fontSize: controlledFontSize,
    onFontSizeChange,
}) => {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const tomePickerRef = useRef<HTMLDivElement>(null);
    const loadTomeButtonRef = useRef<HTMLButtonElement>(null);
    const tomeSearchInputRef = useRef<HTMLInputElement>(null);

    const [internalRcCode, setInternalRcCode] = useState<string>(
        () => controlledRcCode ?? loadRcScript()
    );
    const [internalRcEnabled, setInternalRcEnabled] = useState<boolean>(
        () => controlledRcEnabled ?? loadRcEnabled()
    );
    const [internalFontSize, setInternalFontSize] = useState<number>(() =>
        controlledFontSize !== undefined
            ? clampShellFontSize(controlledFontSize)
            : loadShellFontSize()
    );
    const [isEditingScript, setIsEditingScript] = useState<boolean>(
        () => (controlledRcCode ?? loadRcScript()).trim().length > 0
    );
    const [tomePickerOpen, setTomePickerOpen] = useState<boolean>(false);
    const [tomeSearchQuery, setTomeSearchQuery] = useState<string>("");

    const { editorHeight, handleResizeMouseDown, handleResizeKeyDown } =
        useResizableEditorHeight();

    useEffect(() => {
        const code = controlledRcCode !== undefined ? controlledRcCode : loadRcScript();
        registerUserSymbolsFromCode(code || DEFAULT_RC_ALIASES_SCRIPT);
        if (controlledRcCode !== undefined) {
            setInternalRcCode(controlledRcCode);
            if (controlledRcCode.trim().length > 0) {
                setIsEditingScript(true);
            }
        }
    }, [controlledRcCode]);

    useEffect(() => {
        if (controlledRcEnabled !== undefined) {
            setInternalRcEnabled(controlledRcEnabled);
        }
    }, [controlledRcEnabled]);

    useEffect(() => {
        if (controlledFontSize !== undefined) {
            setInternalFontSize(clampShellFontSize(controlledFontSize));
        }
    }, [controlledFontSize]);

    const effectiveRcCode = internalRcCode;
    const effectiveRcEnabled = internalRcEnabled;
    const effectiveFontSize = internalFontSize;

    const handleFontSizeChange = useCallback(
        (nextSize: number) => {
            const clamped = clampShellFontSize(nextSize);
            setInternalFontSize(clamped);
            saveShellFontSize(clamped);
            onFontSizeChange?.(clamped);
        },
        [onFontSizeChange]
    );

    const handleDecreaseFontSize = useCallback(() => {
        handleFontSizeChange(effectiveFontSize - 1);
    }, [effectiveFontSize, handleFontSizeChange]);

    const handleIncreaseFontSize = useCallback(() => {
        handleFontSizeChange(effectiveFontSize + 1);
    }, [effectiveFontSize, handleFontSizeChange]);

    const handleRcCodeChange = useCallback(
        (nextCode: string) => {
            setInternalRcCode(nextCode);
            saveRcScript(nextCode);
            registerUserSymbolsFromCode(nextCode || DEFAULT_RC_ALIASES_SCRIPT);
            onRcCodeChange?.(nextCode);
            onRcChange?.(nextCode);
        },
        [onRcCodeChange, onRcChange]
    );

    const handleSetRcEnabled = useCallback(
        (next: boolean) => {
            setInternalRcEnabled(next);
            saveRcEnabled(next);
            onRcEnabledChange?.(next);
        },
        [onRcEnabledChange]
    );

    const handleToggleRcEnabled = useCallback(() => {
        handleSetRcEnabled(!effectiveRcEnabled);
    }, [effectiveRcEnabled, handleSetRcEnabled]);

    const availableRcTomes = useMemo(() => {
        const source = tomes && tomes.length > 0 ? tomes : FALLBACK_ELDRITCH_TOMES;
        const shellRcOnly = source.filter((t) => t.tactic?.toUpperCase() === "SHELL_RC");
        if (shellRcOnly.length > 0) {
            return shellRcOnly;
        }
        return FALLBACK_ELDRITCH_TOMES.filter((t) => t.tactic?.toUpperCase() === "SHELL_RC");
    }, [tomes]);

    const shellAliasesTome = useMemo(
        () =>
            availableRcTomes.find((t) => t.name.trim().toLowerCase() === "shell aliases") ||
            availableRcTomes[0] ||
            null,
        [availableRcTomes]
    );

    const filteredRcTomes = useMemo(() => {
        const q = tomeSearchQuery.trim().toLowerCase();
        if (!q) return availableRcTomes;
        return availableRcTomes.filter(
            (t) =>
                t.name.toLowerCase().includes(q) ||
                (t.description && t.description.toLowerCase().includes(q)) ||
                t.eldritch.toLowerCase().includes(q)
        );
    }, [availableRcTomes, tomeSearchQuery]);

    useEffect(() => {
        if (!tomePickerOpen) return;
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                tomePickerRef.current &&
                !tomePickerRef.current.contains(target) &&
                (!loadTomeButtonRef.current || !loadTomeButtonRef.current.contains(target))
            ) {
                setTomePickerOpen(false);
            }
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, [tomePickerOpen]);

    useEffect(() => {
        if (tomePickerOpen) {
            setTimeout(() => tomeSearchInputRef.current?.focus({ preventScroll: true }), 10);
        } else {
            setTomeSearchQuery("");
        }
    }, [tomePickerOpen]);

    const handleSelectRcTome = (tome: ShellTomeItem) => {
        const formatted = formatTomeForComposer(tome);
        setIsEditingScript(true);
        setTomePickerOpen(false);
        handleRcCodeChange(formatted);
        handleSetRcEnabled(true);
        setTimeout(() => textareaRef.current?.focus(), 20);
    };

    const handleSetupShellAliases = () => {
        if (!shellAliasesTome) return;
        const formatted = formatTomeForComposer(shellAliasesTome);
        setIsEditingScript(true);
        setTomePickerOpen(false);
        handleRcCodeChange(formatted);
        handleSetRcEnabled(true);
        (onClose ?? onToggle)?.();
    };

    const handleOpenCustomScript = () => {
        setIsEditingScript(true);
        setTomePickerOpen(false);
        handleRcCodeChange("");
        setTimeout(() => textareaRef.current?.focus(), 20);
    };

    if (!isOpen) {
        return null;
    }

    return (
        <div
            data-testid="session-settings-drawer"
            data-tour="shell-session-settings"
            className="flex flex-col border-t border-gray-800 bg-gray-900 relative"
        >
            {/* Top Vertical Resize Drag Handle (Overlaid on Top Border for Compact Header) */}
            <ShellTooltip label="Drag to resize height" placement="top">
                <div
                    data-testid="session-settings-resize-handle"
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label="Resize session settings"
                    tabIndex={0}
                    onMouseDown={handleResizeMouseDown}
                    onKeyDown={handleResizeKeyDown}
                    className="absolute inset-x-0 top-0 h-1 bg-transparent hover:bg-purple-500/50 cursor-ns-resize z-20 transition-colors"
                />
            </ShellTooltip>

            {/* SessionSettings Toolbar Header */}
            <div className="flex items-center justify-between gap-2 px-3 py-1 bg-gray-900 border-b border-gray-800 text-xs text-gray-400 select-none">
                <div className="flex items-center gap-1.5">
                    <ShellTooltip label="Session Settings (RC)" placement="top">
                        <span className="inline-flex items-center justify-center p-1 text-gray-400">
                            <Settings className="w-4 h-4" />
                        </span>
                    </ShellTooltip>
                    <span className="font-medium text-gray-300">Settings</span>
                </div>

                <div className="flex items-center gap-1.5">
                    <div ref={tomePickerRef} className="relative flex items-center">
                        <ShellTooltip label="Load RC Tome" placement="top">
                            <button
                                type="button"
                                data-testid="session-settings-tome-picker-button"
                                aria-label="Load RC tome"
                                aria-expanded={tomePickerOpen}
                                onClick={() => setTomePickerOpen((prev) => !prev)}
                                className="inline-flex items-center justify-center p-1 rounded-md text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
                            >
                                <BookOpenIcon className="w-4 h-4" />
                            </button>
                        </ShellTooltip>

                        {tomePickerOpen && (
                            <div
                                data-testid="session-settings-tome-picker-popover"
                                role="dialog"
                                aria-label="Search and load RC tome"
                                className="absolute right-0 top-full mt-1.5 w-80 max-w-[calc(100vw-32px)] rounded-lg bg-gray-900 border border-gray-700 shadow-2xl z-30 overflow-hidden"
                            >
                                <div className="p-2 border-b border-gray-800">
                                    <div className="relative">
                                        <Search className="w-4 h-4 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                        <input
                                            ref={tomeSearchInputRef}
                                            type="text"
                                            aria-label="Search RC tomes"
                                            value={tomeSearchQuery}
                                            onChange={(e) => setTomeSearchQuery(e.target.value)}
                                            placeholder="Search RC tomes..."
                                            className="w-full pl-8 pr-3 py-1.5 rounded-md bg-gray-800 border border-gray-700 text-xs text-gray-200 placeholder-gray-400 focus:outline-none focus:border-purple-500"
                                        />
                                    </div>
                                </div>

                                <div className="max-h-56 overflow-y-auto shell-scrollbar divide-y divide-gray-800">
                                    {filteredRcTomes.length === 0 ? (
                                        <div className="p-3 text-center text-xs text-gray-500">
                                            No matching RC tomes found.
                                        </div>
                                    ) : (
                                        filteredRcTomes.map((tome) => (
                                            <button
                                                key={tome.id || tome.name}
                                                type="button"
                                                data-testid="session-settings-tome-option"
                                                onClick={() => handleSelectRcTome(tome)}
                                                className="w-full text-left px-3 py-2 hover:bg-gray-800 transition-colors space-y-0.5"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-xs font-semibold text-gray-200 truncate">
                                                        {tome.name}
                                                    </span>
                                                    {tome.tactic && (
                                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-gray-800 text-gray-400 shrink-0">
                                                            {tome.tactic}
                                                        </span>
                                                    )}
                                                </div>
                                                {tome.description && (
                                                    <p className="text-xs text-gray-400 line-clamp-1">
                                                        {tome.description}
                                                    </p>
                                                )}
                                            </button>
                                        ))
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    <ShellTooltip label="Close session settings" placement="top">
                        <button
                            type="button"
                            onClick={onClose ?? onToggle}
                            aria-label="Close session settings"
                            className="inline-flex items-center justify-center p-1 rounded-md text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </ShellTooltip>
                </div>
            </div>

            {/* Vertically Split Body: Left RC Script Pane + Right General Settings Panel */}
            <div className="flex min-w-0">
                <div className="flex-1 min-w-0">
                    {!isEditingScript ? (
                        <RcInitialChooser
                            editorHeight={editorHeight}
                            loadTomeButtonRef={loadTomeButtonRef}
                            tomePickerOpen={tomePickerOpen}
                            onToggleTomePicker={() => setTomePickerOpen((prev) => !prev)}
                            hasShellAliasesTome={Boolean(shellAliasesTome)}
                            onSetupShellAliases={handleSetupShellAliases}
                            onOpenCustomScript={handleOpenCustomScript}
                        />
                    ) : (
                        <EldritchCodeEditor
                            code={effectiveRcCode}
                            onChange={handleRcCodeChange}
                            disabled={disabled}
                            editorHeight={editorHeight}
                            fontSize={effectiveFontSize}
                            ariaLabel="Shared Eldritch RC script editor"
                            testIdPrefix="session-settings"
                            showDiagnosticsPanel={true}
                            autoFocus={isOpen && isEditingScript}
                            textareaRefExternal={textareaRef}
                        />
                    )}
                </div>

                <SessionGeneralSettingsPanel
                    rcEnabled={effectiveRcEnabled}
                    onToggleRcEnabled={handleToggleRcEnabled}
                    fontSize={effectiveFontSize}
                    onFontSizeChange={handleFontSizeChange}
                    onDecreaseFontSize={handleDecreaseFontSize}
                    onIncreaseFontSize={handleIncreaseFontSize}
                />
            </div>
        </div>
    );
};

export {
    DEFAULT_RC_ALIASES_SCRIPT,
    DEFAULT_SHELL_FONT_SIZE,
    MAX_SHELL_FONT_SIZE,
    MIN_SHELL_FONT_SIZE,
    SHELL_FONT_SIZE_STORAGE_KEY,
    clampShellFontSize,
    loadShellFontSize,
    saveShellFontSize,
};
export default SessionSettings;

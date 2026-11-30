import { useState } from "react";
import { darkSelectTheme } from "../../../utils/selectTheme";
import { useNavigate } from "react-router-dom";
import { Heading, useToast } from "@chakra-ui/react";
import Select, { createFilter, MultiValue } from "react-select";
import Breadcrumbs from "../../../components/Breadcrumbs";
import Button from "../../../components/tavern-base-ui/button/Button";
import AlertError from "../../../components/tavern-base-ui/AlertError";
import { useMutation } from "@apollo/client";
import { CREATE_BUILD_TASK, useBuildProfiles, useOnlineBuilderPlatforms } from "../queries";
import FreeTextSearch from "../../../components/tavern-base-ui/FreeTextSearch";
import { ProfileSelectionTable } from "./ProfileSelectionTable";
import { TargetSelectionTable } from "./TargetSelectionTable";
import { EmptyState, EmptyStateType } from "../../../components/tavern-base-ui/EmptyState";
import CodeBlock from "../../../components/tavern-base-ui/code-block/CodeBlock";
import { FormSteps } from "../../../components/form-steps";
import { TomeTactic } from "../../../utils/enums";
import { useAuthorization } from "../../../context/AuthorizationContext";
import { COMPILE_TARGETS, TRANSPORT_TYPES, CompileTarget, BuildProfile } from "../types";

const STEPS = [
    { name: "Select profile", description: "Step 1", href: "#", step: 0 },
    { name: "Select target", description: "Step 2", href: "#", step: 1 },
    { name: "Confirm details", description: "Step 3", href: "#", step: 2 },
];

// Match the 40px search box beside each filter select so their placeholders line up.
const FILTER_SELECT_STYLES = { control: (base: any) => ({ ...base, minHeight: 40 }) };

type ProfileFilter = { label: string; value: string; kind: "os" | "format" | "tomeType" };

const OS_OPTIONS: ProfileFilter[] = [
    ...Array.from(new Map(COMPILE_TARGETS.map((target) => [target.platform, {
        label: target.platformLabel,
        value: target.platform,
        kind: "os" as const,
    }])).values()),
];
const FORMAT_OPTIONS: ProfileFilter[] = [
    ...Array.from(new Map(COMPILE_TARGETS.map((target) => [target.format, {
        label: target.formatLabel,
        value: target.format,
        kind: "format" as const,
    }])).values()),
];
const TOME_TYPE_OPTIONS: ProfileFilter[] = Object.entries(TomeTactic).map(([value, label]) => ({
    label, value, kind: "tomeType",
}));
const PROFILE_FILTER_OPTIONS = [
    { label: "OS", options: OS_OPTIONS },
    { label: "Target format", options: FORMAT_OPTIONS },
    { label: "Embedded tome type", options: TOME_TYPE_OPTIONS },
];
const TARGET_FILTER_OPTIONS = [
    { label: "OS", options: OS_OPTIONS },
    { label: "Target format", options: FORMAT_OPTIONS },
];

export type AgentBuilderWizardProps = {
    showHeader?: boolean;
    initialProfileId?: string;
    onComplete?: (taskId: string) => void;
    onCancel?: () => void;
};

export const AgentBuilderWizard = ({
    showHeader = true,
    initialProfileId,
    onComplete,
    onCancel,
}: AgentBuilderWizardProps) => {
    const navigate = useNavigate();
    const toast = useToast();
    const [currStep, setCurrStep] = useState(0);
    const { profiles, loading, error: profilesError } = useBuildProfiles();
    const { platforms, loading: buildersLoading, error: buildersError } = useOnlineBuilderPlatforms();
    const { data: authorization } = useAuthorization();
    const [selectedProfileId, setSelectedProfileId] = useState<string | null>(initialProfileId ?? null);
    const selectedProfile = profiles.find((profile) => profile.id === selectedProfileId) ?? profiles[0] ?? null;
    const setSelectedProfile = (profile: BuildProfile) => setSelectedProfileId(profile.id);
    const [createTask, { loading: creating }] = useMutation(CREATE_BUILD_TASK);
    const [error, setError] = useState<string | null>(null);
    const [selectedTarget, setSelectedTarget] = useState<CompileTarget>(COMPILE_TARGETS[0]);
    const targetAvailable = platforms.includes(selectedTarget.platform);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [profileSearch, setProfileSearch] = useState("");
    const [profileFields, setProfileFields] = useState<ProfileFilter[]>([]);
    const [searchKey, setSearchKey] = useState(0);
    const selectedOS = profileFields.filter((field) => field.kind === "os").map((field) => field.value);
    const selectedFormats = profileFields.filter((field) => field.kind === "format").map((field) => field.value);
    const selectedTomeTypes = profileFields.filter((field) => field.kind === "tomeType").map((field) => field.value);
    const targetMatchesFilters = (target: CompileTarget) =>
        (selectedOS.length === 0 || selectedOS.includes(target.platform)) &&
        (selectedFormats.length === 0 || selectedFormats.includes(target.format));

    const clearProfileFilters = () => {
        setProfileSearch("");
        setProfileFields([]);
        setSearchKey((key) => key + 1);
    };

    const query = profileSearch.trim().toLocaleLowerCase();
    const filteredProfiles = profiles.filter((profile) => {
        if (query && !profile.name.toLocaleLowerCase().includes(query) && !profile.description.toLocaleLowerCase().includes(query)) return false;
        if (selectedTomeTypes.length > 0 && !profile.tomes.some((tome) => selectedTomeTypes.includes(tome.tactic))) return false;
        return true;
    });
    const visibleSelectedProfile = filteredProfiles.find((profile) => profile.id === selectedProfile?.id) ?? filteredProfiles[0] ?? null;
    const hasProfileFilters = !!profileSearch.trim() || profileFields.length > 0;

    const [targetSearch, setTargetSearch] = useState("");
    const [targetFields, setTargetFields] = useState<ProfileFilter[]>([]);
    const [targetSearchKey, setTargetSearchKey] = useState(0);

    const clearTargetFilters = () => {
        setTargetSearch("");
        setTargetFields([]);
        setTargetSearchKey((key) => key + 1);
    };

    const targetQuery = targetSearch.trim().toLocaleLowerCase();
    const selectedTargetOS = targetFields.filter((f) => f.kind === "os").map((f) => f.value);
    const selectedTargetFormats = targetFields.filter((f) => f.kind === "format").map((f) => f.value);

    const filteredTargets = COMPILE_TARGETS.filter((target) => {
        if (selectedTargetOS.length > 0 && !selectedTargetOS.includes(target.platform)) return false;
        if (selectedTargetFormats.length > 0 && !selectedTargetFormats.includes(target.format)) return false;
        if (targetQuery) {
            const matchesDesc = target.description.toLocaleLowerCase().includes(targetQuery);
            const matchesFormat = target.formatLabel.toLocaleLowerCase().includes(targetQuery);
            const matchesPlatform = target.platformLabel.toLocaleLowerCase().includes(targetQuery);
            if (!matchesDesc && !matchesFormat && !matchesPlatform) return false;
        }
        return true;
    });

    const hasTargetFilters = !!targetSearch.trim() || targetFields.length > 0;
    const visibleSelectedTarget = filteredTargets.find((t) => t.id === selectedTarget.id) ?? filteredTargets[0] ?? null;

    const startBuild = async () => {
        if (!selectedProfile || creating || !targetAvailable) return;
        setError(null);
        try {
            const { data } = await createTask({ variables: { input: {
                profileID: selectedProfile.id,
                targetOS: selectedTarget.platform,
                targetFormat: selectedTarget.format,
            } } });
            if (!data?.createBuildTask?.id) throw new Error("The server did not return a build task.");
            toast({
                title: "Agent build started",
                description: `Build task #${data.createBuildTask.id} queued. Its artifact is now visible in Assets.`,
                status: "success",
                duration: 5000,
                isClosable: true,
                position: "bottom-right",
            });
            if (onComplete) {
                onComplete(data.createBuildTask.id);
            } else {
                navigate("/assets");
            }
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
        }
    };

    const breadcrumbs = showHeader && (
        <Breadcrumbs pages={[
            { label: "Assets", link: "/assets" },
            { label: "Generate agent", link: "/assets/build" },
        ]} />
    );

    if (buildersLoading || buildersError || platforms.length === 0) {
        return (
            <div className="w-full flex flex-col gap-6">
                {breadcrumbs}
                {profilesError && <AlertError label="Unable to load build profiles" details={profilesError.message} />}
                <div className="min-h-[60vh] flex items-center justify-center">
                    {buildersLoading ? (
                        <EmptyState type={EmptyStateType.loading} label="Loading builders…" />
                    ) : buildersError ? (
                        <EmptyState type={EmptyStateType.error} label="Unable to load builders" details={buildersError.message} />
                    ) : (
                        <EmptyState type={EmptyStateType.noData} label="No online builders available"
                            details={authorization?.me.isAdmin
                                ? "Enroll and start a builder before generating an agent."
                                : "Ask an admin to enroll and start a builder before generating an agent."}>
                            {authorization?.me.isAdmin && <Button buttonStyle={{ color: "purple", size: "md" }}
                                onClick={() => navigate("/admin?tab=builders")}>Enroll builder</Button>}
                        </EmptyState>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="w-full flex flex-col gap-6">
            {breadcrumbs}

            {profilesError && <AlertError label="Unable to load build profiles" details={profilesError.message} />}
            {error && <AlertError label="Unable to start build" details={error} />}
            {loading && profiles.length === 0 && <p role="status">Loading build profiles…</p>}
            <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); if (currStep === 2) void startBuild(); }}>
                <div className="flex flex-row gap-6">
                    <div className="flex-shrink-0 mt-2 lg:block hidden">
                        <FormSteps steps={STEPS} currStep={currStep} />
                    </div>
                    <div className="flex-1 min-w-0">
                        {currStep === 0 && (
                            <div className="flex flex-col gap-6">
                                <div className="flex flex-col gap-1">
                                    <h2 className="text-xl font-semibold text-gray-100">Select build profile</h2>
                                    <p className="text-sm text-gray-300 italic">
                                        Select a profile to configure your agent build
                                    </p>
                                </div>
                                <div className="flex flex-col gap-2">
                                    <div className="grid grid-cols-2 gap-2">
                                        <div className="flex flex-col gap-1 min-w-0">
                                            <div className="flex items-center justify-between gap-2 min-h-[24px]">
                                                <label className="font-medium text-gray-300">Search</label>
                                            </div>
                                            <FreeTextSearch
                                                key={searchKey}
                                                placeholder="Profile name or description"
                                                defaultValue={profileSearch}
                                                setSearch={setProfileSearch}
                                                labelVisible={false}
                                            />
                                        </div>
                                        <div className="relative z-20 flex flex-col gap-1 min-w-0">
                                            <div className="flex items-center justify-between gap-2 min-h-[24px]">
                                                <label className="font-medium text-gray-300">Profile fields</label>
                                                {hasProfileFilters && (
                                                    <Button buttonVariant="ghost" buttonStyle={{ color: "purple", size: "sm" }} onClick={clearProfileFilters}>
                                                        Clear filters
                                                    </Button>
                                                )}
                                            </div>
                                            <Select<ProfileFilter, true>
                                                theme={darkSelectTheme}
                                styles={FILTER_SELECT_STYLES}
                                                isSearchable
                                                isMulti
                                                options={PROFILE_FILTER_OPTIONS}
                                                onChange={(fields: MultiValue<ProfileFilter>) => setProfileFields([...fields])}
                                                filterOption={createFilter({ matchFrom: "any", stringify: (option) => option.label })}
                                                value={profileFields}
                                            />
                                        </div>
                                    </div>
                                    {filteredProfiles.length === 0 ? (
                                        <div className="rounded-md border border-gray-700 py-6">
                                            <EmptyState
                                                type={profiles.length ? EmptyStateType.noMatches : EmptyStateType.noData}
                                                label={profiles.length ? "No matching profiles" : "No build profiles available"}
                                                details={profiles.length ? "Try a different search or clear the filters." : "Please ask an admin to add a profile in the admin panel."}
                                            />
                                        </div>
                                    ) : (
                                        <ProfileSelectionTable
                                            profiles={filteredProfiles}
                                            selectedProfileId={visibleSelectedProfile?.id ?? null}
                                            onSelectProfile={setSelectedProfile}
                                        />
                                    )}
                                </div>
                                <div className="flex flex-row gap-2">
                                    <Button
                                        buttonStyle={{ color: "gray", size: "md" }}
                                        onClick={() => {
                                            if (onCancel) {
                                                onCancel();
                                            } else {
                                                navigate("/assets");
                                            }
                                        }}
                                        aria-label="cancel"
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        buttonStyle={{ color: "purple", size: "md" }}
                                        disabled={!visibleSelectedProfile}
                                        aria-label="continue profile step"
                                        onClick={() => {
                                            if (!visibleSelectedProfile) return;
                                            const matchingTarget = COMPILE_TARGETS.find(targetMatchesFilters);
                                            if (matchingTarget && (selectedOS.length > 0 || selectedFormats.length > 0)) {
                                                setSelectedTarget(matchingTarget);
                                            }
                                            setSelectedProfile(visibleSelectedProfile);
                                            setCurrStep(1);
                                        }}
                                    >
                                        Continue
                                    </Button>
                                </div>
                            </div>
                        )}

                        {currStep === 1 && selectedProfile && (
                            <div className="flex flex-col gap-6">
                                <div className="flex flex-col gap-1">
                                    <h2 className="text-xl font-semibold text-gray-100">Select compilation target</h2>
                                    <p className="text-sm text-gray-300 italic">
                                        Choose the target operating system and format for the compiled agent.
                                    </p>
                                </div>

                                <div className="flex flex-col gap-4">
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div className="flex flex-col gap-1 min-w-0">
                                            <div className="flex items-center justify-between gap-2 min-h-[24px]">
                                                <label className="font-medium text-gray-300">Search</label>
                                            </div>
                                            <FreeTextSearch
                                                key={targetSearchKey}
                                                placeholder="Target description, format or platform..."
                                                setSearch={setTargetSearch}
                                                labelVisible={false}
                                            />
                                        </div>
                                        <div className="relative z-20 flex flex-col gap-1 min-w-0">
                                            <div className="flex items-center justify-between gap-2 min-h-[24px]">
                                                <label className="font-medium text-gray-300">Target fields</label>
                                                {hasTargetFilters && (
                                                    <Button
                                                        buttonVariant="ghost"
                                                        buttonStyle={{ color: "purple", size: "sm" }}
                                                        onClick={clearTargetFilters}
                                                    >
                                                        Clear filters
                                                    </Button>
                                                )}
                                            </div>
                                            <Select<ProfileFilter, true>
                                                theme={darkSelectTheme}
                                styles={FILTER_SELECT_STYLES}
                                                isSearchable
                                                isMulti
                                                options={TARGET_FILTER_OPTIONS}
                                                onChange={(fields: MultiValue<ProfileFilter>) => setTargetFields([...fields])}
                                                filterOption={createFilter({ matchFrom: "any", stringify: (option) => option.label })}
                                                value={targetFields}
                                            />
                                        </div>
                                    </div>

                                    {filteredTargets.length === 0 ? (
                                        <div className="rounded-md border border-gray-700 py-6">
                                            <EmptyState
                                                type={EmptyStateType.noMatches}
                                                label="No matching compilation targets"
                                                details="Try a different search or clear the filters."
                                            />
                                        </div>
                                    ) : (
                                        <TargetSelectionTable
                                            targets={filteredTargets}
                                            selectedTargetId={visibleSelectedTarget?.id ?? null}
                                            onSelectTarget={setSelectedTarget}
                                        />
                                    )}
                                </div>

                                <div className="flex flex-row gap-2">
                                    <Button buttonVariant="ghost" onClick={() => setCurrStep(0)} aria-label="back button">
                                        Back
                                    </Button>
                                    <Button
                                        buttonStyle={{ color: "purple", size: "md" }}
                                        disabled={!visibleSelectedTarget}
                                        onClick={() => {
                                            if (visibleSelectedTarget) {
                                                setSelectedTarget(visibleSelectedTarget);
                                            }
                                            setCurrStep(2);
                                        }}
                                        aria-label="continue target step"
                                    >
                                        Continue
                                    </Button>
                                </div>
                            </div>
                        )}

                        {currStep === 2 && selectedProfile && (
                            <div className="flex flex-col gap-6">
                                <h2 className="text-xl font-semibold text-gray-100">Confirm build details</h2>

                                <div className="flex flex-col gap-3">
                                    <Heading size="sm">Build configuration</Heading>
                                    <div className="rounded-md border border-gray-700 divide-y divide-gray-700 text-sm">
                                    <div className="p-3 flex justify-between">
                                        <span className="text-gray-500">Profile</span>
                                        <span className="font-medium text-gray-100">{selectedProfile.name}</span>
                                    </div>
                                    <div className="p-3 flex justify-between">
                                        <span className="text-gray-500">Target</span>
                                        <span className="font-medium text-gray-100">
                                            {selectedTarget.platformLabel} ({selectedTarget.formatLabel})
                                        </span>
                                    </div>
                                    <div className="p-3 flex justify-between">
                                        <span className="text-gray-500">Build image</span>
                                        <code className="text-xs font-mono text-gray-100">{selectedProfile.buildImage}</code>
                                    </div>
                                    <div className="p-3 flex flex-col gap-2">
                                        <div className="flex justify-between items-center">
                                            <span className="text-gray-500">Transports</span>
                                            <span className="text-xs text-gray-500">
                                                {selectedProfile.transports.length} configured
                                            </span>
                                        </div>
                                        {selectedProfile.transports.length === 0 ? (
                                            <span className="text-gray-400 text-xs italic">None</span>
                                        ) : (
                                            <div className="max-h-48 overflow-y-auto flex flex-col gap-2 pr-1">
                                                {selectedProfile.transports.map((transport, idx) => {
                                                    const typeLabel =
                                                        TRANSPORT_TYPES.find((t) => t.value === transport.type)?.label ??
                                                        transport.type;
                                                    return (
                                                        <div
                                                            key={transport.id || idx}
                                                            className="rounded border border-gray-700 bg-gray-800/50 p-2.5 text-xs flex flex-col gap-1"
                                                        >
                                                            <div className="flex items-center justify-between gap-2">
                                                                <div className="flex items-center gap-2 min-w-0">
                                                                    <span className="font-semibold text-gray-100">{typeLabel}</span>
                                                                    <span className="text-gray-500 font-mono break-all">{transport.uri}</span>
                                                                </div>
                                                                <span className="text-gray-500 flex-shrink-0 ml-2">
                                                                    {transport.interval}s interval{transport.jitter ? ` (±${Math.round(transport.jitter * 100)}% jitter)` : ""}
                                                                </span>
                                                            </div>
                                                            {transport.extra && <div className="flex gap-2 text-gray-500">
                                                                <span className="flex-shrink-0">Extra:</span>
                                                                <span className="font-mono text-gray-100 break-all">{transport.extra}</span>
                                                            </div>}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                    <div className="p-3 flex justify-between">
                                        <span className="text-gray-500">Embedded tomes</span>
                                        <div className="flex flex-col gap-1 items-end">
                                            {selectedProfile.tomes.length === 0 ? (
                                                <span className="text-gray-400">None</span>
                                            ) : (
                                                selectedProfile.tomes.map((tome) => (
                                                    <span key={tome.tomeId} className="font-medium text-gray-100">
                                                        {tome.tomeName}
                                                    </span>
                                                ))
                                            )}
                                        </div>
                                    </div>
                                    </div>
                                </div>

                                <div className="flex flex-col gap-2">
                                    <button
                                        type="button"
                                        className="text-sm font-medium text-purple-700 text-left"
                                        onClick={() => setShowAdvanced((v) => !v)}
                                    >
                                        {showAdvanced ? "Hide" : "Show"} advanced build script options
                                    </button>
                                    {showAdvanced && (
                                        <div className="flex flex-col gap-3">
                                            <Heading size="sm">Build script</Heading>
                                            <CodeBlock code={selectedProfile.buildScript} language="bash" showCopyButton />
                                            <Heading size="sm">Artifact path</Heading>
                                            <CodeBlock code={selectedProfile.artifactPath} language="bash" />
                                        </div>
                                    )}
                                </div>

                                {!targetAvailable && (
                                    <AlertError
                                        label="No compatible online builder"
                                        details={`No online builders are available for ${selectedTarget.platformLabel}. Please enroll and start a builder supporting this target to proceed.`}
                                    />
                                )}

                                <div className="flex flex-row gap-2">
                                    <Button buttonVariant="ghost" onClick={() => setCurrStep(1)} disabled={creating} aria-label="back button">
                                        Back
                                    </Button>
                                    <Button
                                        type="submit"
                                        buttonStyle={{ color: "purple", size: "md" }}
                                        isLoading={creating}
                                        disabled={!targetAvailable}
                                        aria-label="submit agent build"
                                    >
                                        {creating ? "Submitting..." : "Submit"}
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </form>
        </div>
    );
};

export default AgentBuilderWizard;

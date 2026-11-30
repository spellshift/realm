import { useMemo } from "react";
import { ApolloError } from "@apollo/client";
import { Plus } from "lucide-react";
import Table from "../../../components/tavern-base-ui/table/Table";
import { EmptyState, EmptyStateType } from "../../../components/tavern-base-ui/EmptyState";
import Button from "../../../components/tavern-base-ui/button/Button";
import AlertError from "../../../components/tavern-base-ui/AlertError";
import { BuildProfile } from "../types";
import { getProfileColumns } from "./ProfilesTable";

/** "Build profiles" tab -- lists saved profiles, with "Add build profile" below the table. */
export const ProfilesTab = ({
    profiles,
    loading,
    error,
    onAddProfile,
    onGenerateAsset,
    onEditProfile,
    onDeleteProfile,
}: {
    profiles: BuildProfile[];
    loading: boolean;
    error?: ApolloError;
    onAddProfile: () => void;
    onGenerateAsset: (profile: BuildProfile) => void;
    onEditProfile: (profile: BuildProfile) => void;
    onDeleteProfile: (profile: BuildProfile) => void;
}) => {
    const columns = useMemo(() => getProfileColumns(profiles, onGenerateAsset, onEditProfile, onDeleteProfile), [profiles, onGenerateAsset, onEditProfile, onDeleteProfile]);

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-row justify-between items-center border-b border-gray-700 bg-gray-800 gap-2 py-2 sticky top-0 z-5 shadow-sm">
                <div className="flex flex-row gap-2 items-center">
                    <h3 className="text-xl font-semibold leading-6 text-gray-100">Profiles</h3>
                    <p className="text-md text-gray-400">{profiles.length !== undefined && `(${profiles.length})`}</p>
                </div>
                <div className="flex flex-row justify-end gap-2 w-full">
                    <Button
                        buttonVariant="ghost"
                        buttonStyle={{ color: "gray", size: "sm" }}
                        className="h-10"
                        leftIcon={<Plus className="w-4 h-4" />}
                        onClick={onAddProfile}
                    >
                        Add build profile
                    </Button>
                </div>
            </div>
            {error && <AlertError label="Unable to load build profiles" details={error.message} />}
            {loading && profiles.length === 0 ? (
                <p role="status">Loading build profiles…</p>
            ) : profiles.length === 0 ? (
                <div className="rounded-md border border-gray-700 border-t-0 overflow-hidden">
                    <EmptyState
                        type={EmptyStateType.noData}
                        label="No build profiles available"
                        details="Add one to get started."
                    >
                        <Button
                            leftIcon={<Plus className="w-4 h-4" />}
                            buttonStyle={{ color: "purple", size: "md" }}
                            onClick={onAddProfile}
                        >
                            Add build profile
                        </Button>
                    </EmptyState>
                </div>
            ) : (
                <div className="rounded-md border border-gray-700 border-t-0 overflow-x-auto max-w-full">
                    <div className="min-w-[720px] w-full">
                        <Table data={profiles} columns={columns} />
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProfilesTab;

import React from "react";
import { PortalStreamStatus } from "../hooks/useStreamingTerminal";
import { useGhostTerminal } from "../hooks/useGhostTerminal";

export interface GhostTerminalProps {
    portalId: number;
    isActive?: boolean;
    layoutKey?: string;
    fontSize?: number;
    memoryMiB?: number;
    onStatusChange?: (status: PortalStreamStatus) => void;
    onConnectionStatusChange?: (status: PortalStreamStatus) => void;
    onCloseTab?: () => void;
}

const GhostTerminal: React.FC<GhostTerminalProps> = ({
    portalId,
    isActive,
    layoutKey,
    fontSize,
    memoryMiB,
    onStatusChange,
    onConnectionStatusChange,
}) => {
    const { termRef } = useGhostTerminal({
        portalId,
        isActive,
        layoutKey,
        fontSize,
        memoryMiB,
        onStatusChange,
        onConnectionStatusChange,
    });

    return (
        <div className="flex-grow flex flex-col bg-[#11131a] h-full min-w-0 min-h-0 overflow-hidden">
            <div
                ref={termRef}
                className="flex-grow w-full h-full min-w-0 min-h-0 overflow-hidden p-1"
                style={{ height: "100%" }}
            />
        </div>
    );
};

export default GhostTerminal;

import React from "react";
import { CornerDownRight, SquareTerminal, Zap } from "lucide-react";
import eldritchLogo from "../../../assets/eldrich.png";
import { WorkspaceTabKind } from "../utils/workspaceClusterUtils";

export interface SessionTabIconProps {
  kind: WorkspaceTabKind;
  isActive?: boolean;
  isOffline?: boolean;
  privileged?: boolean;
  badgeBgClass?: string;
  className?: string;
}

const BaseSessionGlyph: React.FC<
  Pick<SessionTabIconProps, "kind" | "isActive" | "isOffline" | "className">
> = ({ kind, isActive = false, isOffline = false, className = "w-3.5 h-3.5" }) => {
  if (kind === "shell") {
    return (
      <span className={`inline-flex items-center shrink-0 ${isOffline ? "opacity-55" : ""}`}>
        <img
          src={eldritchLogo}
          alt="Eldritch"
          draggable={false}
          className={`${className} rounded-sm object-contain shrink-0`}
        />
      </span>
    );
  }

  const colorClass = isOffline
    ? "text-gray-500"
    : isActive
    ? "text-gray-200"
    : "text-gray-400";

  if (kind === "pty") {
    return (
      <span className={`inline-flex items-center shrink-0 ${colorClass}`}>
        <SquareTerminal className={`${className} shrink-0`} />
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center shrink-0 ${colorClass}`}>
      <CornerDownRight className={`${className} shrink-0`} />
    </span>
  );
};

const SessionTabIcon: React.FC<SessionTabIconProps> = ({
  kind,
  isActive = false,
  isOffline = false,
  privileged = false,
  badgeBgClass = "bg-[#121622]",
  className = "w-3.5 h-3.5",
}) => {
  if (!privileged) {
    return (
      <BaseSessionGlyph
        kind={kind}
        isActive={isActive}
        isOffline={isOffline}
        className={className}
      />
    );
  }

  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      <BaseSessionGlyph
        kind={kind}
        isActive={isActive}
        isOffline={isOffline}
        className={className}
      />
      <Zap
        aria-label="Privileged session"
        data-testid="session-tab-privileged-bolt"
        className={`w-2.5 h-2.5 absolute -top-1 -left-1.5 ${badgeBgClass} rounded-full text-purple-400 fill-purple-400 stroke-[2.25]`}
      />
    </span>
  );
};

export default SessionTabIcon;

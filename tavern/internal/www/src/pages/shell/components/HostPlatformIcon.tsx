import React from "react";
import { Monitor, Zap } from "lucide-react";
import { FaApple, FaLinux, FaWindows } from "react-icons/fa";
import { formatPlatformKey } from "../utils/workspaceClusterUtils";

export interface HostPlatformIconProps {
  platform?: string | null;
  privileged?: boolean;
  badgeBgClass?: string;
  className?: string;
}

const BasePlatformGlyph: React.FC<{ platform?: string | null; className?: string }> = ({
  platform,
  className = "w-3.5 h-3.5",
}) => {
  const key = formatPlatformKey(platform);
  if (key === "windows") {
    return <FaWindows aria-label="Windows" className={`${className} shrink-0 text-gray-400`} />;
  }
  if (key === "linux") {
    return <FaLinux aria-label="Linux" className={`${className} shrink-0 text-gray-400`} />;
  }
  if (key === "macos") {
    return <FaApple aria-label="macOS" className={`${className} shrink-0 text-gray-400`} />;
  }
  return <Monitor aria-label="Unknown OS" className={`${className} shrink-0 text-gray-400`} />;
};

const HostPlatformIcon: React.FC<HostPlatformIconProps> = ({
  platform,
  privileged = false,
  badgeBgClass = "bg-[#0f131c]",
  className = "w-3.5 h-3.5",
}) => {
  if (!privileged) {
    return (
      <span className="inline-flex items-center justify-center shrink-0">
        <BasePlatformGlyph platform={platform} className={className} />
      </span>
    );
  }

  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      <BasePlatformGlyph platform={platform} className={className} />
      <Zap
        aria-label="Privileged access"
        className={`w-2.5 h-2.5 absolute -top-1 -left-1.5 ${badgeBgClass} rounded-full text-purple-400 fill-purple-400 stroke-[2.25]`}
      />
    </span>
  );
};

export default HostPlatformIcon;

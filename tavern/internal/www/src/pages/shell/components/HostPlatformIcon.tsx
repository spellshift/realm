import React from "react";
import { Monitor, Zap } from "lucide-react";
import { FaApple, FaWindows } from "react-icons/fa";
import { formatPlatformKey } from "../utils/workspaceClusterUtils";

export interface HostPlatformIconProps {
  platform?: string | null;
  privileged?: boolean;
  badgeBgClass?: string;
  className?: string;
}

const LinuxTuxSvg: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg
    className={`${className} shrink-0`}
    viewBox="0 0 448 512"
    aria-label="Linux"
  >
    <path
      fill="#d1d5db"
      stroke="#9ca3af"
      strokeWidth="24"
      d="M420 403.8c-3.6-4-5.3-11.6-7.2-19.7-1.8-8.1-3.9-16.8-10.5-22.4-1.3-1.1-2.6-2.1-4-2.9-1.3-.8-2.7-1.5-4.1-2 9.2-27.3 5.6-54.5-3.7-79.1-11.4-30.1-31.3-56.4-46.5-74.4-17.1-21.5-33.7-41.9-33.4-72C311.1 85.4 315.7.1 234.8 0 132.4-.2 158 103.4 156.9 135.2c-1.7 23.4-6.4 41.8-22.5 64.7-18.9 22.5-45.5 58.8-58.1 96.7-6 17.9-8.8 36.1-6.2 53.3-6.5 5.8-11.4 14.7-16.6 20.2-4.2 4.3-10.3 5.9-17 8.3s-14 6-18.5 14.5c-2.1 3.9-2.8 8.1-2.8 12.4 0 3.9.6 7.9 1.2 11.8 1.2 8.1 2.5 15.7.8 20.8-5.2 14.4-5.9 24.4-2.2 31.7 3.8 7.3 11.4 10.5 20.1 12.3 17.3 3.6 40.8 2.7 59.3 12.5 19.8 10.4 39.9 14.1 55.9 10.4 11.6-2.6 21.1-9.6 25.9-20.2 12.5-.1 26.3-5.4 48.3-6.6 14.9-1.2 33.6 5.3 55.1 4.1.6 2.3 1.4 4.6 2.5 6.7v.1c8.3 16.7 23.8 24.3 40.3 23 16.6-1.3 34.1-11 48.3-27.9 13.6-16.4 36-23.2 50.9-32.2 7.4-4.5 13.4-10.1 13.9-18.3.4-8.2-4.4-17.3-15.5-29.7z"
    />
    <path
      fill="#1f2937"
      d="M220.8 123.3c1 .5 1.8 1.7 3 1.7 1.1 0 2.8-.4 2.9-1.5.2-1.4-1.9-2.3-3.2-2.9-1.7-.7-3.9-1-5.5-.1-.4.2-.8.7-.6 1.1.3 1.3 2.3 1.1 3.4 1.7zm-21.9 1.7c1.2 0 2-1.2 3-1.7 1.1-.6 3.1-.4 3.5-1.6.2-.4-.2-.9-.6-1.1-1.6-.9-3.8-.6-5.5.1-1.3.6-3.4 1.5-3.2 2.9.1 1 1.8 1.5 2.8 1.4z"
    />
    <path
      fill="#d1d5db"
      d="M223.7 87.3c9.8-22.2 34.2-21.8 44-.4 6.5 14.2 3.6 30.9-4.3 40.4-1.6-.8-5.9-2.6-12.6-4.9 1.1-1.2 3.1-2.7 3.9-4.6 4.8-11.8-.2-27-9.1-27.3-7.3-.5-13.9 10.8-11.8 23-4.1-2-9.4-3.5-13-4.4-1-6.9-.3-14.6 2.9-21.8zM183 75.8c10.1 0 20.8 14.2 19.1 33.5-3.5 1-7.1 2.5-10.2 4.6 1.2-8.9-3.3-20.1-9.6-19.6-8.4.7-9.8 21.2-1.8 28.1 1 .8 1.9-.2-5.9 5.5-15.6-14.6-10.5-52.1 8.4-52.1z"
    />
  </svg>
);

const BasePlatformGlyph: React.FC<{ platform?: string | null; className?: string }> = ({
  platform,
  className = "w-3.5 h-3.5",
}) => {
  const key = formatPlatformKey(platform);
  if (key === "windows") {
    return <FaWindows aria-label="Windows" className={`${className} shrink-0 text-gray-400`} />;
  }
  if (key === "linux") {
    return <LinuxTuxSvg className={className} />;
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

import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ShellEmptyLanding from "../ShellEmptyLanding";

describe("ShellEmptyLanding", () => {
  it("renders beacon launch rows, search filter, open server sessions, and access action", () => {
    const onSelectLauncherBeacon = vi.fn();
    const onResumeServerShell = vi.fn();
    const onResumeServerPivot = vi.fn();
    const onOpenAccessDrawer = vi.fn();

    render(
      <MemoryRouter>
        <ShellEmptyLanding
          launcherOptions={[
            {
              hostId: "h1",
              hostName: "web-01",
              hostIp: "10.0.1.5",
              platform: "PLATFORM_LINUX",
              beaconId: "b1",
              beaconName: "beacon-root",
              principal: "root",
              privileged: true,
              transport: "gRPC",
              offline: false,
            },
            {
              hostId: "h2",
              hostName: "win-dc",
              hostIp: "10.0.1.10",
              platform: "PLATFORM_WINDOWS",
              beaconId: "b2",
              beaconName: "beacon-off",
              principal: "SYSTEM",
              privileged: true,
              transport: "HTTP",
              offline: true,
            },
          ]}
          openServerShells={[
            {
              id: "42",
              hostId: "h1",
              hostName: "web-01",
              beaconName: "beacon-root",
              principal: "root",
            },
          ]}
          openServerPivots={[
            {
              id: "99",
              shellId: "42",
              hostId: "h1",
              hostName: "web-01",
              beaconName: "beacon-root",
              kind: "ssh",
              destination: "admin@10.0.2.8",
            },
          ]}
          onSelectLauncherBeacon={onSelectLauncherBeacon}
          onResumeServerShell={onResumeServerShell}
          onResumeServerPivot={onResumeServerPivot}
          onOpenAccessDrawer={onOpenAccessDrawer}
        />
      </MemoryRouter>
    );

    expect(screen.getByTestId("shell-empty-landing")).toBeInTheDocument();
    expect(screen.getByTestId("landing-beacon-b1")).toBeInTheDocument();
    // Offline hidden by default
    expect(screen.queryByTestId("landing-beacon-b2")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("landing-beacon-b1"));
    expect(onSelectLauncherBeacon).toHaveBeenCalledWith(
      expect.objectContaining({ beaconId: "b1" })
    );

    fireEvent.click(screen.getByTestId("landing-resume-shell-42"));
    expect(onResumeServerShell).toHaveBeenCalledWith("42");

    fireEvent.click(screen.getByTestId("landing-resume-pivot-99"));
    expect(onResumeServerPivot).toHaveBeenCalledWith("99", "42");

    fireEvent.click(screen.getByTestId("landing-open-access-btn"));
    expect(onOpenAccessDrawer).toHaveBeenCalledTimes(1);

    // Filtering narrows online list
    fireEvent.change(screen.getByTestId("landing-beacon-search"), {
      target: { value: "nomatch" },
    });
    expect(screen.queryByTestId("landing-beacon-b1")).not.toBeInTheDocument();
    expect(screen.getByText("No matching beacons available")).toBeInTheDocument();

    // Toggling show offline reveals offline beacon when query cleared
    fireEvent.change(screen.getByTestId("landing-beacon-search"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByLabelText("Show offline"));
    expect(screen.getByTestId("landing-beacon-b2")).toBeInTheDocument();
  });
});

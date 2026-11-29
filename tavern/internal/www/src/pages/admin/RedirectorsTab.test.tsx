import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ChakraProvider } from "@chakra-ui/react";
import { useState } from "react";
import { RedirectorsTab } from "./RedirectorsTab";

const query = vi.fn();
const mutation = vi.fn();
const save = vi.fn();
const refetch = vi.fn();

vi.mock("@apollo/client", async (importOriginal) => {
    const original = await importOriginal<typeof import("@apollo/client")>();
    return {
        ...original,
        useQuery: (...args: unknown[]) => query(...args),
        useMutation: (...args: unknown[]) => mutation(...args),
    };
});

const renderTab = () => render(<ChakraProvider><RedirectorsTab /></ChakraProvider>);

describe("RedirectorsTab", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        refetch.mockResolvedValue({});
        save.mockResolvedValue({ data: { setRedirectorEnabled: false } });
        mutation.mockReturnValue([save, { loading: false }]);
        query.mockReturnValue({
            data: { redirectors: [{ id: "9", domains: ["one.example", "two.example"], online: true, enabled: true }] },
            loading: false,
            refetch,
        });
    });

    it("shows one card per deployment with all domains and independent status", () => {
        query.mockReturnValue({
            data: { redirectors: [
                { id: "9", domains: ["one.example", "two.example"], online: true, enabled: true },
                { id: "10", domains: ["offline.example"], online: false, enabled: true },
            ] },
            loading: false,
            refetch,
        });
        renderTab();
        expect(screen.getByText("one.example")).toBeInTheDocument();
        expect(screen.getByText("two.example")).toBeInTheDocument();
        expect(screen.getAllByRole("button")).toHaveLength(2);
        expect(screen.getAllByText("Connection:")).toHaveLength(2);
        expect(screen.getByRole("img", { name: "Online" })).toHaveClass("bg-green-500");
        expect(screen.getByRole("img", { name: "Offline" })).toHaveClass("bg-red-500");
        expect(screen.queryByText("Online")).not.toBeInTheDocument();
        expect(screen.queryByText("Offline")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Disable redirector for one.example, two.example/ })).toHaveClass("text-red-700");
        expect(query.mock.calls[0][1]).toMatchObject({ pollInterval: 30000 });
    });

    it("sends one deployment-level disable and refetches server state", async () => {
        renderTab();
        fireEvent.click(screen.getByRole("button", { name: /Disable redirector/ }));
        await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ variables: { redirectorID: "9", enabled: false } })));
        await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
        const options = save.mock.calls[0][0];
        const updateQuery = vi.fn();
        options.update({ updateQuery }, { data: { setRedirectorEnabled: false } });
        const updated = updateQuery.mock.calls[0][1]({ redirectors: [
            { id: "9", enabled: true }, { id: "10", enabled: true },
        ] });
        expect(updated.redirectors).toMatchObject([{ id: "9", enabled: false }, { id: "10", enabled: true }]);
    });

    it("enables a disabled deployment with the normal action button", async () => {
        query.mockReturnValue({
            data: { redirectors: [{ id: "10", domains: ["offline.example"], online: false, enabled: false }] },
            loading: false,
            refetch,
        });
        renderTab();
        const button = screen.getByRole("button", { name: /Enable redirector for offline.example/ });
        expect(button).toHaveClass("text-gray-900");
        fireEvent.click(button);
        await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ variables: { redirectorID: "10", enabled: true } })));
    });

    it("keeps server state and shows an error when the toggle request fails", async () => {
        save.mockRejectedValue(new Error("update failed"));
        mutation.mockImplementation(() => {
            const [error, setError] = useState<Error | undefined>();
            return [async (options: unknown) => {
                try {
                    return await save(options);
                } catch (cause) {
                    setError(cause as Error);
                    throw cause;
                }
            }, { loading: false, error }];
        });
        renderTab();
        fireEvent.click(screen.getByRole("button", { name: /Disable redirector/ }));
        await waitFor(() => expect(screen.getByText("update failed")).toBeInTheDocument());
        expect(screen.getByRole("button", { name: /Disable redirector/ })).toBeInTheDocument();
        expect(refetch).not.toHaveBeenCalled();
    });

    it("shows a list error without showing an empty state", () => {
        query.mockReturnValue({ data: undefined, loading: false, error: new Error("list failed"), refetch });
        renderTab();
        expect(screen.getByText("list failed")).toBeInTheDocument();
        expect(screen.queryByText("No managed redirectors available.")).not.toBeInTheDocument();
    });
});

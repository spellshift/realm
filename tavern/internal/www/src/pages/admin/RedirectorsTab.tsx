import { gql, useMutation, useQuery } from "@apollo/client";
import AlertError from "../../components/tavern-base-ui/AlertError";
import Button from "../../components/tavern-base-ui/button/Button";

export const GET_REDIRECTORS = gql`
    query AdminRedirectors {
        redirectors { id domains enabled online }
    }
`;

export const SET_REDIRECTOR_ENABLED = gql`
    mutation SetRedirectorEnabled($redirectorID: ID!, $enabled: Boolean!) {
        setRedirectorEnabled(redirectorID: $redirectorID, enabled: $enabled)
    }
`;

type Redirector = {
    id: string;
    domains: string[];
    enabled: boolean;
    online: boolean;
};

export const RedirectorsTab = () => {
    const { data, loading, error, refetch } = useQuery<{ redirectors: Redirector[] }>(GET_REDIRECTORS, {
        pollInterval: 30000,
    });
    const [setEnabled, { loading: saving, error: mutationError }] = useMutation<{ setRedirectorEnabled: boolean }>(SET_REDIRECTOR_ENABLED);
    const redirectors = data?.redirectors ?? [];

    const toggle = async (redirector: Redirector) => {
        try {
            await setEnabled({
                variables: { redirectorID: redirector.id, enabled: !redirector.enabled },
                update: (cache, result) => {
                    const enabled = result.data?.setRedirectorEnabled;
                    if (enabled === undefined) return;
                    cache.updateQuery<{ redirectors: Redirector[] }>({ query: GET_REDIRECTORS }, (current) => {
                        if (!current) return current;
                        return {
                            redirectors: current.redirectors.map((item) =>
                                item.id === redirector.id ? { ...item, enabled } : item
                            ),
                        };
                    });
                },
            });
            await refetch();
        } catch {
            // The mutation error is rendered below; keep the action at server state.
        }
    };

    return (
        <div className="flex flex-col gap-3">
            <h3 className="text-xl font-semibold leading-6 text-gray-900">Redirectors</h3>
            {error && <AlertError label="Unable to load redirectors" details={error.message} />}
            {mutationError && <AlertError label="Unable to update redirector" details={mutationError.message} />}
            {loading && redirectors.length === 0 && <p role="status">Loading redirectors…</p>}
            {!loading && !error && redirectors.length === 0 && <p className="text-gray-600">No managed redirectors available.</p>}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                {redirectors.map((redirector) => (
                    <div key={redirector.id} className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 text-sm text-gray-700">
                                <span>Connection:</span>
                                <span
                                    role="img"
                                    aria-label={redirector.online ? "Online" : "Offline"}
                                    title={redirector.online ? "Online" : "Offline"}
                                    className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${redirector.online ? "bg-green-500" : "bg-red-500"}`}
                                />
                            </div>
                            <Button
                                aria-label={`${redirector.enabled ? "Disable" : "Enable"} redirector for ${redirector.domains.join(", ")}`}
                                buttonVariant="outline"
                                buttonStyle={{ color: redirector.enabled ? "red" : "gray", size: "sm" }}
                                disabled={saving}
                                onClick={() => void toggle(redirector)}
                            >
                                {redirector.enabled ? "Disable" : "Enable"}
                            </Button>
                        </div>
                        <ul className="flex flex-col gap-1 break-all">
                            {redirector.domains.map((domain) => <li key={domain} className="text-gray-900">{domain}</li>)}
                        </ul>
                    </div>
                ))}
            </div>
        </div>
    );
};

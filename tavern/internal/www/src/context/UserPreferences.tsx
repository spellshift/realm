import React, { createContext, useCallback, useContext, useState } from "react";

export const SIDEBAR_MINIMIZED_STORAGE_KEY = "tavern.sidebarMinimized";

const loadSidebarMinimized = (): boolean => {
    try {
        return typeof window !== "undefined" && window.localStorage.getItem(SIDEBAR_MINIMIZED_STORAGE_KEY) === "true";
    } catch {
        return false;
    }
};

type UserPreferencesType = {
    sidebarMinimized: boolean;
    setSidebarMinimized: React.Dispatch<React.SetStateAction<boolean>>;
    hasProvider?: boolean;
};

const defaultValue: UserPreferencesType = {
    sidebarMinimized: false,
    setSidebarMinimized: () => {},
    hasProvider: false,
};

export const UserPreferencesContext = createContext(defaultValue);

export const UserPreferencesContextProvider = ({ children }: { children: React.ReactNode }) => {
    const [sidebarMinimized, setSidebarMinimizedState] = useState<boolean>(() => loadSidebarMinimized());

    const setSidebarMinimized: React.Dispatch<React.SetStateAction<boolean>> = useCallback((value) => {
        setSidebarMinimizedState((prev) => {
            const next = typeof value === "function" ? value(prev) : value;
            try {
                if (typeof window !== "undefined") {
                    window.localStorage.setItem(SIDEBAR_MINIMIZED_STORAGE_KEY, String(next));
                }
            } catch {
                // Ignore localStorage access failures
            }
            return next;
        });
    }, []);

    return (
        <UserPreferencesContext.Provider value={{ sidebarMinimized, setSidebarMinimized, hasProvider: true }}>
            {children}
        </UserPreferencesContext.Provider>
    );
};

export const EnsureUserPreferencesContextProvider = ({ children }: { children: React.ReactNode }) => {
    const existing = useContext(UserPreferencesContext);
    if (existing.hasProvider) {
        return <>{children}</>;
    }
    return <UserPreferencesContextProvider>{children}</UserPreferencesContextProvider>;
};

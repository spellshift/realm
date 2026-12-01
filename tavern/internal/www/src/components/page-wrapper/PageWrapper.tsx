import React, { createContext, useContext, useState } from 'react'
import { AccessGate } from '../access-gate';
import FullSidebarNav from './FullSidebarNav';
import MobileNav from './MobileNav';
import MinimizedSidebarNav from './MinimizedSidebarNav';
import { EnsureUserPreferencesContextProvider, UserPreferencesContext } from '../../context/UserPreferences';
import { PageNavItem } from '../../utils/enums';
import { classNames, getNavItemFromPath } from '../../utils/utils';
import { Outlet, useLocation } from 'react-router-dom'
import { FilterProvider } from '../../context/FilterContext';
import { SortsProvider } from '../../context/SortContext';
import { CreateQuestModalProvider } from '../../context/CreateQuestModalContext';

export const PageWrapperContext = createContext(false);

const PageWrapperFrame = ({ children }: { children: React.ReactNode }) => {
  const { pathname } = useLocation();
  const currNavItem = getNavItemFromPath(pathname);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { sidebarMinimized, setSidebarMinimized } = useContext(UserPreferencesContext);
  const isShellPage = currNavItem === PageNavItem.shells;

  return (
    <div className={classNames("bg-gray-900 text-gray-200 min-h-screen", isShellPage ? "h-screen flex flex-col overflow-hidden" : "")}>
      {sidebarMinimized ? (
        <MinimizedSidebarNav currNavItem={currNavItem} handleSidebarMinimized={setSidebarMinimized} />
      ) : (
        <FullSidebarNav currNavItem={currNavItem} handleSidebarMinimized={setSidebarMinimized} />
      )}
      <MobileNav currNavItem={currNavItem} sidebarOpen={sidebarOpen} handleSidebarOpen={setSidebarOpen} />

      <main
        className={classNames(
          isShellPage ? "flex-1 min-h-0 flex flex-col overflow-hidden" : "py-4",
          sidebarMinimized ? "lg:ml-12" : "lg:ml-64"
        )}
      >
        {isShellPage ? (
          children
        ) : (
          <div className="px-4 sm:px-6 xl:px-8 flex flex-col gap-4">
            {children}
          </div>
        )}
      </main>
    </div>
  );
};

export const MainSideNavLayout = ({ children }: { children: React.ReactNode }) => {
  return (
    <AccessGate>
      <EnsureUserPreferencesContextProvider>
        <PageWrapperContext.Provider value={true}>
          <PageWrapperFrame>
            <FilterProvider>
              <SortsProvider>
                <CreateQuestModalProvider>
                  {children}
                </CreateQuestModalProvider>
              </SortsProvider>
            </FilterProvider>
          </PageWrapperFrame>
        </PageWrapperContext.Provider>
      </EnsureUserPreferencesContextProvider>
    </AccessGate>
  );
};

export const PageWrapper = () => (
  <MainSideNavLayout>
    <Outlet />
  </MainSideNavLayout>
);
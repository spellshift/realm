import { useContext, useState } from 'react'
import { AccessGate } from '../access-gate';
import FullSidebarNav from './FullSidebarNav';
import MobileNav from './MobileNav';
import MinimizedSidebarNav from './MinimizedSidebarNav';
import { UserPreferencesContext } from '../../context/UserPreferences';
import { classNames, getNavItemFromPath } from '../../utils/utils';
import { Outlet, useLocation } from 'react-router-dom'
import { FilterProvider } from '../../context/FilterContext';
import { SortsProvider } from '../../context/SortContext';
import { CreateQuestModalProvider } from '../../context/CreateQuestModalContext';

export const PageWrapper = () => {
  const { pathname } = useLocation();
  const currNavItem = getNavItemFromPath(pathname);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { sidebarMinimized, setSidebarMinimized } = useContext(UserPreferencesContext);

  return (
    <AccessGate>
      <div className="bg-gray-900 text-gray-200 min-h-screen">
        {sidebarMinimized ?
          <MinimizedSidebarNav currNavItem={currNavItem} handleSidebarMinimized={setSidebarMinimized} />
          :
          <FullSidebarNav currNavItem={currNavItem} handleSidebarMinimized={setSidebarMinimized} />
        }
        <MobileNav currNavItem={currNavItem} sidebarOpen={sidebarOpen} handleSidebarOpen={setSidebarOpen} />

        <main className={classNames("lg:py-4", sidebarMinimized ? "lg:ml-12" : "lg:ml-64")}>
          <div className="px-4 sm:px-6 xl:px-8 flex flex-col gap-4">
            <FilterProvider>
              <SortsProvider>
                <CreateQuestModalProvider>
                  <Outlet />
                </CreateQuestModalProvider>
              </SortsProvider>
            </FilterProvider>
          </div>
        </main>
      </div>
    </AccessGate>
  )
}

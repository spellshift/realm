import { Link } from 'react-router-dom';
import { classNames } from '../../utils/utils';
import logo from '../../assets/eldrich.png';
import { ArrowLeftOnRectangleIcon } from '@heroicons/react/24/outline';
import { usePageNavigation } from './usePageNavigation';
import { Avatar, HStack } from '@chakra-ui/react';
import { useAuthorization } from '../../context/AuthorizationContext';
import NotificationBell from '../notifications/NotificationBell';

type FullSidebarNavProps = {
    currNavItem?: string;
    handleSidebarMinimized: (arg: boolean) => void;
}

const FullSidebarNav = ({ currNavItem, handleSidebarMinimized }: FullSidebarNavProps) => {
    const navigation = usePageNavigation();
    const { data } = useAuthorization();
    const user = data?.me;

    return (
        <div className="hidden lg:fixed lg:inset-y-0 lg:z-40 lg:flex lg:w-64 lg:flex-col">
            {/* Sidebar component */}
            <div className="flex grow flex-col gap-y-3 overflow-y-auto bg-gray-900 border-r border-gray-800 px-3 py-3 select-none">
                <div className="flex flex-row items-center justify-between">
                    <a href='/' aria-label="Realm" className="flex items-center gap-2 p-1 rounded-md hover:bg-gray-800 transition-colors">
                        <img
                            className="h-6 w-auto"
                            src={logo}
                            alt="Realm"
                            width="24"
                            height="24"
                        />
                        <div className="text-white text-sm leading-6 font-semibold tracking-wide">Realm</div>
                    </a>
                    <button
                        aria-label="Minimize"
                        className="flex items-center justify-center p-2 rounded-md text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
                        onClick={() => handleSidebarMinimized(true)}
                    >
                        <ArrowLeftOnRectangleIcon className="h-5 w-5" />
                    </button>
                </div>
                <nav className="flex flex-1 flex-col">
                    <ul className="flex flex-1 flex-col gap-y-3">
                        <li>
                            <ul className="space-y-1.5">
                                {navigation.map((item) => (
                                    <li key={item.name}>
                                        {item.internal ? (
                                            <Link
                                                to={item.href}
                                                className={classNames(
                                                    item.name === currNavItem
                                                        ? 'bg-gray-800 text-white'
                                                        : 'text-gray-400 hover:text-white hover:bg-gray-800',
                                                    'group flex items-center gap-x-3 rounded-md p-2 text-sm font-semibold transition-colors'
                                                )}
                                            >
                                                <item.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                                                {item.name}
                                            </Link>
                                        ) : (
                                            <a
                                                href={item.href}
                                                target={item?.target ? '__blank' : undefined}
                                                className={classNames(
                                                    item.name === currNavItem
                                                        ? 'bg-gray-800 text-white'
                                                        : 'text-gray-400 hover:text-white hover:bg-gray-800',
                                                    'group flex items-center gap-x-3 rounded-md p-2 text-sm font-semibold transition-colors'
                                                )}
                                            >
                                                <item.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                                                {item.name}
                                            </a>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </li>
                    </ul>
                </nav>
                <div className="mt-auto">
                    <HStack justify="space-between">
                        <Link to="/profile" className={classNames(
                            currNavItem === 'Profile' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-white',
                            'group flex items-center gap-x-3 rounded-md p-1.5 text-sm font-semibold transition-colors flex-1'
                        )}>
                            <Avatar size="xs" name={user?.name || ''} src={user?.photoURL || undefined} />
                            <span aria-hidden="true">{user?.name}</span>
                        </Link>
                        <NotificationBell />
                    </HStack>
                </div>
            </div>
        </div>
    );
}
export default FullSidebarNav;

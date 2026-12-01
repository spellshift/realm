import { Link } from 'react-router-dom';
import { classNames } from '../../utils/utils';
import { ArrowRightOnRectangleIcon } from '@heroicons/react/24/outline';
import logo from '../../assets/eldrich.png';
import { usePageNavigation } from './usePageNavigation';
import { Tooltip } from '@chakra-ui/react';
import UserAvatar from './UserAvatar';
import { useAuthorization } from '../../context/AuthorizationContext';
import NotificationBell from '../notifications/NotificationBell';

type MinimizedSidebarNavProps = {
    currNavItem?: string;
    handleSidebarMinimized: (arg: boolean) => void
}

const MinimizedSidebarNav = ({ currNavItem, handleSidebarMinimized }: MinimizedSidebarNavProps) => {
    const navigation = usePageNavigation();
    const { data } = useAuthorization();
    const user = data?.me;

    return (
        <div className="hidden lg:fixed lg:inset-y-0 lg:z-40 lg:flex lg:w-12 lg:flex-col justify-between items-center bg-gray-900 border-r border-gray-800 py-3 select-none">
            {/* Sidebar component */}
            <div className="flex flex-1 flex-col items-center w-full overflow-y-auto no-scrollbar">
                <Tooltip
                    label="Expand"
                    placement="right"
                    bg="gray.900"
                    color="white"
                    borderRadius="md"
                    border="1px solid"
                    borderColor="gray.700"
                    hasArrow
                >
                    <button
                        aria-label="Expand"
                        className="flex items-center justify-center p-2 mb-3 rounded-md text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
                        onClick={() => handleSidebarMinimized(false)}
                    >
                        <ArrowRightOnRectangleIcon className="h-5 w-5" />
                    </button>
                </Tooltip>
                <nav className="flex flex-1 flex-col items-center w-full">
                    <ul className="flex flex-col items-center space-y-1.5 w-full px-1.5">
                        {navigation.map((item) => {
                            const itemClasses = classNames(
                                item.name === currNavItem
                                    ? 'bg-gray-800 text-white'
                                    : 'text-gray-400 hover:text-white hover:bg-gray-800',
                                'group flex items-center justify-center rounded-md p-2 text-sm font-semibold transition-colors'
                            );

                            return (
                                <li key={item.name}>
                                    <Tooltip
                                        label={item.name}
                                        placement="right"
                                        bg="gray.900"
                                        color="white"
                                        borderRadius="md"
                                        border="1px solid"
                                        borderColor="gray.700"
                                        hasArrow
                                    >
                                        {item.internal ? (
                                            <Link
                                                aria-label={item.name}
                                                to={item.href}
                                                className={itemClasses}
                                            >
                                                <item.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                                            </Link>
                                        ) : (
                                            <a
                                                aria-label={item.name}
                                                href={item.href}
                                                target={item?.target ? '__blank' : undefined}
                                                className={itemClasses}
                                            >
                                                <item.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                                            </a>
                                        )}
                                    </Tooltip>
                                </li>
                            );
                        })}
                    </ul>
                </nav>
            </div>
            <div className="mt-auto pt-3 flex flex-col items-center gap-3 w-full px-1.5">
                <div className="flex flex-col items-center gap-3">
                    <NotificationBell />
                    <Tooltip
                        label={user?.name ? `Profile (${user.name})` : 'Profile'}
                        placement="right"
                        bg="gray.900"
                        color="white"
                        borderRadius="md"
                        border="1px solid"
                        borderColor="gray.700"
                        hasArrow
                    >
                        <Link to="/profile" aria-label="Profile" className={classNames(
                            currNavItem === 'Profile' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-white',
                            'group flex items-center justify-center rounded-md p-1.5 text-sm leading-6 font-semibold transition-colors'
                        )}>
                            <UserAvatar name={user?.name} src={user?.photoURL} />
                        </Link>
                    </Tooltip>
                </div>
                <Tooltip
                    label="Realm"
                    placement="right"
                    bg="gray.900"
                    color="white"
                    borderRadius="md"
                    border="1px solid"
                    borderColor="gray.700"
                    hasArrow
                >
                    <a
                        href='/'
                        aria-label="Realm"
                        className="flex items-center justify-center p-1 rounded-md hover:bg-gray-800 transition-colors"
                    >
                        <img
                            className="h-6 w-auto"
                            src={logo}
                            alt="Realm"
                            width="24"
                            height="24"
                        />
                    </a>
                </Tooltip>
            </div>
        </div>
    );
}
export default MinimizedSidebarNav;

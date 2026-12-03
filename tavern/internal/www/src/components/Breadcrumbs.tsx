import { HomeIcon } from '@heroicons/react/20/solid'
import { Link } from 'react-router-dom'
import { classNames } from '../utils/utils'

export default function Breadcrumbs({ pages }: { pages: Array<{ label: string | undefined, link: string | undefined }> }) {
    return (
        <nav aria-label="Breadcrumb" className="flex">
            <ol className="flex items-center space-x-2 py-2">
                <li className="flex">
                    <div className="flex items-center">
                        <Link to="/" className="flex items-center rounded-md p-1 text-gray-300 hover:text-white hover:bg-gray-800 transition-colors">
                            <HomeIcon aria-hidden="true" className="h-4 w-4 flex-shrink-0" />
                            <span className="sr-only">Home</span>
                        </Link>
                    </div>
                </li>
                {pages.map((page, index) => (
                    <li key={`${page.label}-${index}`} className="flex">
                        <div className="flex items-center">
                            <svg
                                fill="currentColor"
                                viewBox="0 0 24 44"
                                preserveAspectRatio="none"
                                aria-hidden="true"
                                className="h-4 w-1.5 flex-shrink-0 text-gray-300"
                            >
                                <path d="M.293 0l22 22-22 22h1.414l22-22-22-22H.293z" />
                            </svg>
                            <Link
                                to={page.link || ""}
                                aria-current={(pages.length - 1 === index) ? 'page' : undefined}
                                className={classNames(
                                    'ml-2 rounded-md px-1.5 py-0.5 text-xs font-semibold transition-colors',
                                    pages.length - 1 === index
                                        ? 'bg-gray-800 text-white'
                                        : 'text-gray-300 hover:text-white hover:bg-gray-800'
                                )}
                            >{page.label}
                            </Link>
                        </div>
                    </li>
                ))}
            </ol>
        </nav>
    )
}

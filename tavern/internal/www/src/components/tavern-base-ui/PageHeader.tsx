import { ReactNode } from "react"

type PageHeaderType = {
    title: string,
    description?: string
    children?: ReactNode
}
const PageHeader = ({ title, description, children }: PageHeaderType) => {
    return (
        <div className="border-b border-gray-700 flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex-1 flex flex-col gap-2">
                <h3 className="text-lg font-semibold leading-6 text-gray-100">{title}</h3>
                {description &&
                    <div className="max-w-2xl text-sm">
                        {description}
                    </div>
                }
                {children && <div className="max-w-2xl text-sm">{children}</div>}
            </div>
        </div>
    )
}
export default PageHeader;

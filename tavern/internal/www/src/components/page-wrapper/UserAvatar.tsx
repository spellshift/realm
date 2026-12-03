import { useState } from 'react';

type UserAvatarProps = {
    name?: string | null;
    src?: string | null;
};

// Small circular avatar (24px): shows the photo, or the user's initial if there is none.
const UserAvatar = ({ name, src }: UserAvatarProps) => {
    const [failed, setFailed] = useState(false);
    const initial = (name || '').trim().charAt(0).toUpperCase();

    return (
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-600 text-xs font-medium text-white">
            {src && !failed ? (
                <img src={src} alt={name || ''} className="h-full w-full object-cover" onError={() => setFailed(true)} />
            ) : (
                initial
            )}
        </span>
    );
};
export default UserAvatar;

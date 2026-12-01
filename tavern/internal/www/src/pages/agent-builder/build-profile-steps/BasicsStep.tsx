import Button from "../../../components/tavern-base-ui/button/Button";
import FormTextField from "../../../components/tavern-base-ui/FormTextField";
import { TextArea } from "../../../components/tavern-base-ui/TextArea";

type BasicsStepProps = {
    name: string;
    description: string;
    buildImage: string;
    onNameChange: (value: string) => void;
    onDescriptionChange: (value: string) => void;
    onBuildImageChange: (value: string) => void;
    canContinue: boolean;
    onCancel: () => void;
    onNext: () => void;
};

export const BasicsStep = ({
    name,
    description,
    buildImage,
    onNameChange,
    onDescriptionChange,
    onBuildImageChange,
    canContinue,
    onCancel,
    onNext,
}: BasicsStepProps) => (
    <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
            <h2 className="text-xl font-semibold text-gray-100">Basics</h2>
            <p className="text-sm text-gray-300 italic">Name the profile and set its build image.</p>
        </div>
        <div className="flex flex-col gap-4">
            <FormTextField
                htmlFor="profileName"
                label="Name"
                size="sm"
                placeholder="e.g. Stealth DNS"
                value={name}
                onChange={(e) => onNameChange(e.target.value)}
            />
            <div className="flex flex-col gap-1">
                <label htmlFor="profileDescription" className="font-medium text-gray-300">Description</label>
                <TextArea
                    id="profileDescription"
                    size="sm"
                    rows={2}
                    placeholder="What is this profile for?"
                    value={description}
                    onChange={(e) => onDescriptionChange(e.target.value)}
                />
            </div>
            <FormTextField
                htmlFor="buildImage"
                label="Build image"
                size="sm"
                placeholder="spellshift/devcontainer:main"
                value={buildImage}
                onChange={(e) => onBuildImageChange(e.target.value)}
            />
        </div>
        <div className="flex flex-row gap-2">
            <Button buttonVariant="ghost" onClick={onCancel}>Cancel</Button>
            <Button
                buttonStyle={{ color: "purple", size: "md" }}
                disabled={!canContinue}
                aria-label="continue basics step"
                onClick={onNext}
            >
                Continue
            </Button>
        </div>
    </div>
);

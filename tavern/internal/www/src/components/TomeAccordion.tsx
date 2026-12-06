import { ReactNode } from "react";
import { Accordion, AccordionButton, AccordionIcon, AccordionItem, AccordionPanel } from "@chakra-ui/react";
import CodeBlock from "./tavern-base-ui/code-block/CodeBlock";
import { TomeNode } from "../utils/interfacesQuery";
import { FieldInputParams } from "../utils/interfacesUI";
import { toDisplayString } from "../utils/utils";

type Props = {
    tome: TomeNode;
    params: Array<FieldInputParams>;
    showParamValues?: boolean;
    isExpanded?: boolean;
    onToggle?: (expandedIndex: number) => void;
    leftContent?: ReactNode;
    showDetailsButton?: boolean;
}

type ParamDisplayProps = {
    params: Array<FieldInputParams>;
};

const ParamValuesDisplay = ({ params }: ParamDisplayProps) => (
    <>
        {params.map((paramDef: FieldInputParams) => {
            const displayValue = toDisplayString(paramDef.value);
            if (!displayValue) return null;
            return (
                <div className="flex flex-row gap-1 text-sm text-gray-300" key={paramDef.name}>
                    <div className="capitalize">{paramDef.name}:</div>
                    <div className="break-all">{displayValue}</div>
                </div>
            );
        })}
    </>
);

const ParamCodeBlock = ({ params }: ParamDisplayProps) => (
    <div className="mx-3 flex flex-col gap-0">
        {params.map((paramDef: FieldInputParams) => {
            const displayValue = toDisplayString(paramDef.value);
            if (!displayValue) return null;
            return (
                <div className="flex flex-row items-center justify-left text-gray-200" key={paramDef.name}>
                    <div className="capitalize text-sm">{paramDef.name}:</div>
                    <CodeBlock inlineButton code={displayValue} language="md" showCopyButton/>
                </div>
            );
        })}
    </div>
);

const ParamLabelsDisplay = ({ params }: ParamDisplayProps) => (
    <div className="flex flex-row flex-wrap gap-1 text-sm text-gray-300">
        Parameters:
        {params.map((element: FieldInputParams, index: number) => (
            <div key={`${index}_${element.name}`}>
                {element.label}{index < (params.length - 1) && ","}
            </div>
        ))}
    </div>
);

const TomeAccordion = (props: Props) => {
    const {
        tome,
        params,
        showParamValues = true,
        isExpanded,
        onToggle,
        leftContent,
        showDetailsButton = true,
    } = props;

    const isControlled = isExpanded !== undefined;
    const accordionIndex = isControlled ? (isExpanded ? 0 : -1) : undefined;
    const hasParams = params && params.length > 0;
    const hasTactic = tome.tactic && tome.tactic !== "UNSPECIFIED";

    return (
        <Accordion
            index={accordionIndex}
            allowToggle
            className="w-full"
            onChange={onToggle ? (expandedIndex: number) => onToggle(expandedIndex) : undefined}
        >
            <AccordionItem border="none">
                <h2>
                    <AccordionButton>
                        <div className="flex flex-row gap-4 w-full justify-between items-center">
                            {leftContent}
                            <div className="flex-1 text-left flex flex-col w-full gap-1">
                                <div className="text-gray-300 break-all">
                                    {tome.name}
                                </div>
                                {showParamValues && hasParams && <ParamValuesDisplay params={params} />}
                                {!showParamValues && hasParams && <ParamLabelsDisplay params={params} />}
                                {hasTactic && (
                                    <div className="text-sm text-gray-300 gap-2">
                                        Tactic: <span className="lowercase">{tome.tactic}</span>
                                    </div>
                                )}
                            </div>
                            {showDetailsButton && (
                                <div className="text-sm items-center px-2">
                                    <AccordionIcon />
                                </div>
                            )}
                        </div>
                    </AccordionButton>
                </h2>
                {tome.eldritch && (
                    <AccordionPanel pb={2} pl={10} pr={4} className="bg-gray-900">
                        <>
                            {showParamValues && hasParams && <ParamCodeBlock params={params} />}
                            <CodeBlock code={tome.eldritch} language="python" />
                        </>
                    </AccordionPanel>
                )}
            </AccordionItem>
        </Accordion>
    );
}
export default TomeAccordion;

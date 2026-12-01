import React from 'react';
import { CheckIcon } from '@heroicons/react/20/solid'
import { StepStatus } from '../../utils/enums';

function classNames(...classes: string[]) {
  return classes.filter(Boolean).join(' ')
}

export interface FormStep {
  name: string;
  description: string;
  href: string;
  step: number;
}

type Props = {
  currStep: number;
  steps: Array<FormStep>;
}
export const FormSteps = (props: Props) => {
  const { currStep, steps } = props;

  return (
    <nav aria-label="Progress">
      <ol className="overflow-hidden">
        {steps.map((step, stepIdx) => {
          const status = currStep > step.step ? StepStatus.Complete : currStep === step.step ? StepStatus.Current : StepStatus.Upcoming;

          return (
            <li key={step.name} className={classNames(stepIdx !== steps.length - 1 ? 'pb-10' : '', 'relative')}>
              {status === StepStatus.Complete ? (
                <>
                  {stepIdx !== steps.length - 1 ? (
                    <div className="absolute top-4 left-4 -ml-px mt-0.5 h-full w-0.5 bg-purple-600" aria-hidden="true" />
                  ) : null}
                  <div className="group relative flex items-start">
                    <span className="flex h-9 items-center">
                      <span className="relative z-10 flex h-8 w-8 items-center justify-center rounded-full bg-purple-600 group-hover:bg-purple-800">
                        <CheckIcon className="h-5 w-5 text-white" aria-hidden="true" />
                      </span>
                    </span>
                    <span className="ml-4 flex min-w-0 flex-col">
                      <span className="text-sm font-medium text-gray-200">{step.name}</span>
                      <span className="text-sm text-gray-200">{step.description}</span>
                    </span>
                  </div>
                </>
              ) : status === StepStatus.Current ? (
                <>
                  {stepIdx !== steps.length - 1 ? (
                    <div className="absolute top-4 left-4 -ml-px mt-0.5 h-full w-0.5 bg-gray-600" aria-hidden="true" />
                  ) : null}
                  <div className="group relative flex items-start" aria-current="step">
                    <span className="flex h-9 items-center" aria-hidden="true">
                      <span className="relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 border-purple-700 bg-gray-800">
                        <span className="h-2.5 w-2.5 rounded-full bg-purple-600" />
                      </span>
                    </span>
                    <span className="ml-4 flex min-w-0 flex-col">
                      <span className="text-sm font-medium text-purple-600">{step.name}</span>
                      <span className="text-sm text-gray-200">{step.description}</span>
                    </span>
                  </div>
                </>
              ) : (
                <>
                  {stepIdx !== steps.length - 1 ? (
                    <div className="absolute top-4 left-4 -ml-px mt-0.5 h-full w-0.5 bg-gray-600" aria-hidden="true" />
                  ) : null}
                  <div className="group relative flex items-start">
                    <span className="flex h-9 items-center" aria-hidden="true">
                      <span className="relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 border-gray-600 bg-gray-800">
                        <span className="h-2.5 w-2.5 rounded-full bg-transparent" />
                      </span>
                    </span>
                    <span className="ml-4 flex min-w-0 flex-col">
                      <span className="text-sm font-medium text-gray-200">{step.name}</span>
                      <span className="text-sm text-gray-200">{step.description}</span>
                    </span>
                  </div>
                </>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

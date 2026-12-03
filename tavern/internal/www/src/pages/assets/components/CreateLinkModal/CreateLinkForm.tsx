import { Checkbox, Input, InputProps, Tabs, TabList, TabPanels, Tab, TabPanel, TabProps } from "@chakra-ui/react";
import Button from "../../../../components/tavern-base-ui/button/Button";

// Matches the dark-mode styling used by tavern-base-ui's Input-based fields
// (FormTextField, TextArea, FreeTextSearch): gray.100 text, gray.600 border,
// gray.700 on hover, purple accent on focus, red.500 when invalid.
const getInputStyleProps = (isInvalid: boolean): InputProps => ({
    color: "gray.100",
    _placeholder: { color: "gray.500" },
    boxShadow: "none",
    borderColor: isInvalid ? "red.500" : "gray.600",
    _hover: { borderColor: isInvalid ? "red.500" : "gray.700" },
    _focusVisible: { borderColor: isInvalid ? "red.500" : "#7429C6", boxShadow: "none" },
});

// Pill-tab styling matching the dashboard's chart time-range switcher
// (e.g. BeaconSummaryCard/QuestSummaryCard TabList): gray.700 track, gray.900
// + purple.500 selected pill with a subtle shadow, purple focus ring.
const pillTabProps: TabProps = {
    px: 4,
    py: 1.5,
    fontSize: "sm",
    fontWeight: "medium",
    borderRadius: "md",
    transition: "background-color 0.15s, color 0.15s",
    color: "gray.300",
    _hover: { color: "white", bg: "gray.700" },
    _selected: { bg: "gray.900", color: "purple.500", boxShadow: "sm" },
    _focusVisible: { boxShadow: "0 0 0 2px var(--chakra-colors-purple-600)" },
};

const CreateLinkForm = ({ formik, setOpen }: any) => (
    <form onSubmit={formik.handleSubmit} className="flex flex-col gap-4">
        <div>
            <div className="flex items-center gap-2 mb-2">
                <Checkbox
                    isChecked={formik.values.hasDownloadLimit}
                    onChange={(e) => formik.setFieldValue("hasDownloadLimit", e.target.checked)}
                    colorScheme="purple"
                >
                    <span className="text-sm font-medium text-gray-300">Limit Downloads</span>
                </Checkbox>
            </div>

            {formik.values.hasDownloadLimit && (
                <div>
                    <Input
                        type="number"
                        min="1"
                        name="downloadLimit"
                        required
                        value={formik.values.downloadLimit}
                        onChange={formik.handleChange}
                        onBlur={formik.handleBlur}
                        mt={1}
                        size="sm"
                        {...getInputStyleProps(Boolean(formik.touched.downloadLimit && formik.errors.downloadLimit))}
                    />
                    {formik.touched.downloadLimit && formik.errors.downloadLimit && (
                        <p className="mt-1 text-sm text-red-400">{formik.errors.downloadLimit}</p>
                    )}
                </div>
            )}
        </div>

        <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
                Expires In
            </label>
            <Tabs
                index={formik.values.expiryMode}
                onChange={(index) => formik.setFieldValue("expiryMode", index)}
                variant="unstyled"
                size="sm"
            >
                <TabList display="flex" borderRadius="lg" bg="gray.700" p={1} w="fit-content">
                    <Tab {...pillTabProps}>10min</Tab>
                    <Tab {...pillTabProps}>1hr</Tab>
                    <Tab {...pillTabProps}>Custom</Tab>
                </TabList>
                <TabPanels>
                    <TabPanel p={0} pt={2}>
                        <p className="text-sm text-gray-300">Link will expire in 10 minutes.</p>
                    </TabPanel>
                    <TabPanel p={0} pt={2}>
                        <p className="text-sm text-gray-300">Link will expire in 1 hour.</p>
                    </TabPanel>
                    <TabPanel p={0} pt={2}>
                        <Input
                            type="datetime-local"
                            name="expiresAt"
                            required={formik.values.expiryMode === 2}
                            value={formik.values.expiresAt}
                            onChange={formik.handleChange}
                            onBlur={formik.handleBlur}
                            size="sm"
                            {...getInputStyleProps(Boolean(formik.touched.expiresAt && formik.errors.expiresAt))}
                        />
                        {formik.touched.expiresAt && formik.errors.expiresAt && (
                            <p className="mt-1 text-sm text-red-400">{formik.errors.expiresAt}</p>
                        )}
                    </TabPanel>
                </TabPanels>
            </Tabs>
        </div>

        <div>
            <label htmlFor="path" className="block text-sm font-medium text-gray-300">
                Path
            </label>
            <div className="flex rounded-md shadow-sm mt-1">
                <span className="inline-flex items-center rounded-l-md border border-r-0 border-gray-600 bg-gray-800 px-3 text-gray-300 sm:text-sm">
                    /cdn/
                </span>
                <Input
                    type="text"
                    id="path"
                    name="path"
                    required
                    value={formik.values.path}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    size="sm"
                    className="rounded-l-none"
                    {...getInputStyleProps(Boolean(formik.touched.path && formik.errors.path))}
                />
            </div>
            {formik.touched.path && formik.errors.path && (
                <p className="mt-1 text-sm text-red-400">{formik.errors.path}</p>
            )}
        </div>

        <div className="flex justify-end gap-2 mt-4">
            <Button
                type="button"
                onClick={() => setOpen(false)}
                buttonVariant="outline"
                buttonStyle={{ color: "gray", size: "md" }}
            >
                Cancel
            </Button>
            <Button
                type="submit"
                disabled={formik.isSubmitting}
                buttonVariant="solid"
                buttonStyle={{ color: "purple", size: "md" }}
            >
                {formik.isSubmitting ? "Creating..." : "Create Link"}
            </Button>
        </div>
    </form>);

export default CreateLinkForm;

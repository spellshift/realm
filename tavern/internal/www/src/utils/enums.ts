export enum StepStatus {
    Current = "CURRENT",
    Upcoming = "UPCOMING",
    Complete = "COMPLETE",
}
export enum PageNavItem {
    dashboard="Dashboard",
    quests='Quests',
    documentation='Documentation',
    playground='API Playground',
    tasks='Tasks',
    hosts="Hosts",
    shells="Shells",
    tomes="Tomes",
    assets="Assets",
    admin="Admin",
    processes="Processes",
    files="Files",
    credentials="Credentials",
    agentBuilder="Agent Builder",
    screenshots="Screenshots"
}
export enum SupportedPlatforms {
    Windows="PLATFORM_WINDOWS",
    Linux='PLATFORM_LINUX',
    MacOS='PLATFORM_MACOS',
    BSD='PLATFORM_BSD',
    Platform_Unknown='PLATFORM_UNSPECIFIED'
}

// Mirrors builderpb.TargetFormat (tavern/internal/builder/builderpb) --
// the artifact formats a BuildTask can target.
export enum SupportedFormats {
    Bin = "TARGET_FORMAT_BIN",
    Cdylib = "TARGET_FORMAT_CDYLIB",
    WindowsService = "TARGET_FORMAT_WINDOWS_SERVICE",
}

export enum SupportedTransports {
    DNS="TRANSPORT_DNS",
    GRPC="TRANSPORT_GRPC",
    HTTP1="TRANSPORT_HTTP1",
    ICMP="TRANSPORT_ICMP",
    QUIC="TRANSPORT_QUIC",
    TCP_BIND="TRANSPORT_TCP_BIND",
    UDS="TRANSPORT_UDS",
    Transport_Unspecified="TRANSPORT_UNSPECIFIED"
}

export enum OnlineOfflineFilterType {
  OnlineBeacons = 'onlineBeacons',
  OfflineHost = 'offlineHost',
  RecentlyLostHost = 'recentlyLostHost',
  RecentlyLostBeacons = 'recentlyLostBeacons'
}

export enum TableRowLimit {
    QuestRowLimit=14,
    TaskRowLimit=14,
    HostRowLimit=14,
    AssetRowLimit=14
}
export enum PrincipalAdminTypes {
    root='root',
    Administrator='Administrator',
    SYSTEM="SYSTEM"
}

export enum TaskChartKeys {
    taskError="Tasks with errors",
    taskNoError ="Tasks without errors",
    taskCreated= "Tasks created"
}

export enum DEFAULT_QUERY_TYPE{
    hostIDQuery="HOST_ID_QUERY",
    questIdQuery= "QUEST_ID_QUERY",
    questDetailsQuery= "QUEST_DETAILS_QUERY",
}

export enum OrderDirection {
    Asc = "ASC",
    Desc = "DESC",
}

export enum QuestOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    Name = "NAME",
}

export enum TaskOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    ClaimedAt = "CLAIMED_AT",
    ExecStartedAt = "EXEC_STARTED_AT",
    ExecFinishedAt = "EXEC_FINISHED_AT",
    OutputSize = "OUTPUT_SIZE",
}

export enum HostOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    LastSeenAt = "LAST_SEEN_AT",
    Name = "NAME",
}

export enum AssetOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    Name = "NAME",
    Size = "SIZE",
}


export enum BeaconOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    LastSeenAt = "LAST_SEEN_AT",
    NextSeenAt = "NEXT_SEEN_AT",
    Interval = "INTERVAL",
}

export enum ProcessOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    Name = "NAME",
    ProcessId = "PROCESS_ID",
    ParentProcessId = "PARENT_PROCESS_ID",
    ProcessStartTime = "PROCESS_START_TIME",
}

export enum HostFileOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    Name = "NAME",
    Size = "SIZE",
}

export enum HostCredentialOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    Principal = "PRINCIPAL",
}

// Mirrors ent's ScreenshotOrderField (tavern/internal/graphql/schema/ent.graphql) --
// the fields by which Screenshot connections can be ordered.
export enum ScreenshotOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    Name = "NAME",
    Size = "SIZE",
}

export enum RepositoryOrderField {
    CreatedAt = "CREATED_AT",
    LastModifiedAt = "LAST_MODIFIED_AT",
    LastImportedAt = "LAST_IMPORTED_AT",
}

export enum TomeSupportModel {
    UNSPECIFIED = "Unspecified",
    FIRST_PARTY = "First party",
    COMMUNITY = "Community",
}

export enum TomeTactic {
    UNSPECIFIED = "Unspecified",
    RECON = "Recon",
    RESOURCE_DEVELOPMENT = "Resource development",
    INITIAL_ACCESS = "Initial access",
    EXECUTION = "Execution",
    PERSISTENCE = "Persistence",
    PRIVILEGE_ESCALATION = "Privilege escalation",
    DEFENSE_EVASION = "Defense evasion",
    CREDENTIAL_ACCESS = "Credential access",
    DISCOVERY = "Discovery",
    LATERAL_MOVEMENT = "Lateral movement",
    COLLECTION = "Collection",
    COMMAND_AND_CONTROL = "Command and control",
    EXFILTRATION = "Exfiltration",
    IMPACT = "Impact",
    SHELL_RC = "Shell RC",
}

export enum TomeFilterFieldKind {
    SupportModel = "SupportModel",
    Tactic = "Tactic",
}

export enum NotificationPriority {
    Urgent = "Urgent",
    High = "High",
    Medium = "Medium",
    Low = "Low",
}

export enum EventKind {
    BEACON_LOST = "BEACON_LOST",
    HOST_ACCESS_NEW = "HOST_ACCESS_NEW",
    HOST_ACCESS_RECOVERED = "HOST_ACCESS_RECOVERED",
    HOST_ACCESS_LOST = "HOST_ACCESS_LOST",
    QUEST_COMPLETED = "QUEST_COMPLETED",
    NEW_USER_REQUEST = "NEW_USER_REQUEST",
}

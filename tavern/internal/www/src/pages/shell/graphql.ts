import { gql } from "@apollo/client";

export const GET_SHELL = gql`
  query GetShell($id: ID!) {
    node(id: $id) {
      ... on Shell {
        id
        createdAt
        closedAt
        owner {
          id
          name
        }
        beacon {
          id
          name
          principal
          agentIdentifier
          interval
          transport
          host {
            id
            name
            primaryIP
            externalIP
            platform
            credentials {
              edges {
                node {
                  id
                  principal
                  kind
                  secret
                  createdAt
                }
              }
            }
            tags {
              edges {
                node {
                  id
                  name
                  kind
                }
              }
            }
          }
        }
        portals {
          id
          closedAt
        }
        pivots {
          edges {
            node {
              id
              createdAt
              kind
              destination
              port
              closedAt
              data
            }
          }
        }
      }
    }
  }
`;

export const GET_SHELL_HISTORY = gql`
  query GetShellHistory($id: ID!) {
    node(id: $id) {
      ... on Shell {
        id
        closedAt
        portals {
          id
          closedAt
        }
        pivots {
          edges {
            node {
              id
              createdAt
              kind
              destination
              port
              closedAt
              data
            }
          }
        }
        shellTasks(last: 100) {
          totalCount
          pageInfo {
            hasNextPage
            hasPreviousPage
            startCursor
            endCursor
          }
          edges {
            cursor
            node {
              id
              createdAt
              claimedAt
              execStartedAt
              execFinishedAt
              input
              output
              error
              creator {
                id
                name
                photoURL
              }
              reportedCredentials {
                id
                principal
                kind
              }
              reportedFiles {
                id
                path
                size
              }
              reportedProcesses {
                id
              }
            }
          }
        }
      }
    }
  }
`;

export const GET_SHELL_CROSS_SESSION_HISTORY = gql`
  query GetShellCrossSessionHistory {
    crossSessionShells: shells(last: 20, where: { hasShellTasks: true }) {
      edges {
        node {
          id
          beacon {
            id
            name
            host {
              id
              name
            }
          }
          shellTasks(last: 40) {
            edges {
              node {
                id
                createdAt
                claimedAt
                execStartedAt
                execFinishedAt
                input
                output
                error
                creator {
                  id
                  name
                  photoURL
                }
                reportedCredentials {
                  id
                  principal
                  kind
                }
                reportedFiles {
                  id
                  path
                  size
                }
                reportedProcesses {
                  id
                }
              }
            }
          }
        }
      }
    }
  }
`;

export const GET_SHELL_KNOWLEDGE_GRAPH = gql`
  query GetShellKnowledgeGraph($hostId: ID!) {
    currentHost: node(id: $hostId) {
      ... on Host {
        id
        name
        primaryIP
        externalIP
        platform
        credentials {
          totalCount
          edges {
            node {
              id
              principal
              kind
              secret
              createdAt
              lastModifiedAt
            }
          }
        }
        files(last: 15) {
          totalCount
          edges {
            node {
              id
              path
              size
              owner
              permissions
              createdAt
            }
          }
        }
        processes {
          totalCount
        }
        beacons {
          totalCount
          edges {
            node {
              id
              name
              principal
              transport
              lastSeenAt
              nextSeenAt
              interval
              shells {
                edges {
                  node {
                    id
                    createdAt
                    closedAt
                    owner {
                      id
                      name
                    }
                    activeUsers {
                      edges {
                        node {
                          id
                          name
                          photoURL
                        }
                      }
                    }
                    pivots {
                      edges {
                        node {
                          id
                          createdAt
                          kind
                          destination
                          port
                          closedAt
                          data
                        }
                      }
                    }
                    shellTasks(last: 25) {
                      edges {
                        node {
                          id
                          input
                          output
                          error
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    hosts(first: 500, orderBy: [{ field: CREATED_AT, direction: DESC }]) {
      totalCount
      edges {
        node {
          id
          name
          primaryIP
          externalIP
          platform
          lastSeenAt
          tags {
            edges {
              node {
                id
                name
                kind
              }
            }
          }
          beacons {
            totalCount
            edges {
              node {
                id
                name
                principal
                transport
                lastSeenAt
                nextSeenAt
                interval
                shells {
                  edges {
                    node {
                      id
                      createdAt
                      closedAt
                      owner {
                        id
                        name
                      }
                      activeUsers {
                        edges {
                          node {
                            id
                            name
                            photoURL
                          }
                        }
                      }
                      pivots {
                        edges {
                          node {
                            id
                            createdAt
                            kind
                            destination
                            port
                            closedAt
                            data
                          }
                        }
                      }
                      shellTasks(last: 25) {
                        edges {
                          node {
                            id
                            input
                            output
                            error
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
          credentials {
            totalCount
            edges {
              node {
                id
                principal
                kind
                secret
                createdAt
              }
            }
          }
          files(last: 15) {
            totalCount
            edges {
              node {
                id
                path
                size
                owner
                permissions
                createdAt
              }
            }
          }
        }
      }
    }
    networkHosts(first: 500, orderBy: [{ field: CREATED_AT, direction: DESC }]) {
      totalCount
      edges {
        node {
          id
          name
          hostname
          ipAddress
          subnet
          openPorts
          host {
            id
            name
            primaryIP
            externalIP
            platform
            lastSeenAt
            credentials {
              totalCount
              edges {
                node {
                  id
                  principal
                  kind
                  secret
                  createdAt
                }
              }
            }
          }
          credentials {
            totalCount
            edges {
              node {
                id
                principal
                kind
                secret
                createdAt
              }
            }
          }
          networks {
            edges {
              node {
                id
                name
                subnet
                description
              }
            }
          }
        }
      }
    }
    networks(first: 200) {
      totalCount
      edges {
        node {
          id
          name
          subnet
          description
          networkHosts {
            edges {
              node {
                id
                name
                hostname
                ipAddress
                subnet
                openPorts
              }
            }
          }
        }
      }
    }
  }
`;

export const CREATE_NETWORK_HOST_MUTATION = gql`
  mutation CreateNetworkHostFromShell($input: CreateNetworkHostInput!) {
    createNetworkHost(input: $input) {
      id
      name
      hostname
      ipAddress
      subnet
      openPorts
      host {
        id
        name
      }
      networks {
        edges {
          node {
            id
            name
            subnet
          }
        }
      }
    }
  }
`;

export const UPDATE_NETWORK_HOST_MUTATION = gql`
  mutation UpdateNetworkHostFromShell($networkHostID: ID!, $input: UpdateNetworkHostInput!) {
    updateNetworkHost(networkHostID: $networkHostID, input: $input) {
      id
      name
      hostname
      ipAddress
      subnet
      openPorts
    }
  }
`;

export const CREATE_CREDENTIAL_MUTATION = gql`
  mutation CreateHostCredentialFromShell($input: CreateHostCredentialInput!) {
    createCredential(input: $input) {
      id
      principal
      kind
      secret
      createdAt
    }
  }
`;

export const GET_BEACON_STATUS = gql`
  query GetBeaconStatus($id: ID!) {
    node(id: $id) {
      ... on Beacon {
        lastSeenAt
        nextSeenAt
        interval
        history(last: 100) {
          totalCount
          edges {
            node {
              id
              createdAt
              latency
            }
          }
        }
      }
    }
  }
`;

export const GET_PORTAL_STATUS = gql`
  query GetPortalStatus($id: ID!) {
    node(id: $id) {
      ... on Portal {
        closedAt
      }
    }
  }
`;

export const CLOSE_PORTAL_MUTATION = gql`
  mutation ClosePortal($id: ID!) {
    closePortal(portalID: $id) {
      id
      closedAt
    }
  }
`;

export const CLOSE_PIVOT_MUTATION = gql`
  mutation ClosePivot($pivotID: ID!) {
    closePivot(pivotID: $pivotID) {
      id
      closedAt
    }
  }
`;

export const CREATE_SHELL_MUTATION = gql`
  mutation CreateShellFromShellPage($beaconId: ID!) {
    createShell(input: { beaconID: $beaconId }) {
      id
    }
  }
`;

export const CLOSE_SHELL_MUTATION = gql`
  mutation CloseShell($shellID: ID!) {
    closeShell(shellID: $shellID) {
      id
      closedAt
    }
  }
`;

export const GET_WORKSPACE_HOSTS = gql`
  query GetWorkspaceHosts {
    hosts(first: 500, orderBy: [{ field: CREATED_AT, direction: DESC }]) {
      totalCount
      edges {
        node {
          id
          name
          primaryIP
          externalIP
          platform
          lastSeenAt
          tags {
            edges {
              node {
                id
                name
                kind
              }
            }
          }
          beacons {
            totalCount
            edges {
              node {
                id
                name
                principal
                transport
                lastSeenAt
                nextSeenAt
                interval
                shells {
                  edges {
                    node {
                      id
                      createdAt
                      closedAt
                      portals {
                        id
                        closedAt
                      }
                      owner {
                        id
                        name
                      }
                      activeUsers {
                        edges {
                          node {
                            id
                            name
                            photoURL
                          }
                        }
                      }
                      pivots {
                        edges {
                          node {
                            id
                            createdAt
                            kind
                            destination
                            port
                            closedAt
                            data
                          }
                        }
                      }
                      shellTasks(last: 25) {
                        edges {
                          node {
                            id
                            input
                            output
                            error
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
          credentials {
            totalCount
            edges {
              node {
                id
                principal
                kind
                secret
                createdAt
              }
            }
          }
          files(last: 15) {
            totalCount
            edges {
              node {
                id
                path
                size
                owner
                permissions
                createdAt
              }
            }
          }
        }
      }
    }
    networkHosts(first: 500, orderBy: [{ field: CREATED_AT, direction: DESC }]) {
      totalCount
      edges {
        node {
          id
          name
          hostname
          ipAddress
          subnet
          openPorts
          host {
            id
            name
            primaryIP
            externalIP
            platform
            lastSeenAt
            credentials {
              totalCount
              edges {
                node {
                  id
                  principal
                  kind
                  secret
                  createdAt
                }
              }
            }
          }
          credentials {
            totalCount
            edges {
              node {
                id
                principal
                kind
                secret
                createdAt
              }
            }
          }
          networks {
            edges {
              node {
                id
                name
                subnet
                description
              }
            }
          }
        }
      }
    }
    networks(first: 200) {
      totalCount
      edges {
        node {
          id
          name
          subnet
          description
          networkHosts {
            edges {
              node {
                id
                name
                hostname
                ipAddress
                subnet
                openPorts
              }
            }
          }
        }
      }
    }
  }
`;

export const GET_SHELL_ACTIVE_USERS = gql`
  query GetShellActiveUsers($id: ID!) {
    node(id: $id) {
      ... on Shell {
        activeUsers {
          edges {
            node {
              id
              name
              photoURL
            }
          }
        }
      }
    }
  }
`;

export const GET_SHELL_TOMES = gql`
  query GetShellTomes {
    tomes {
      edges {
        node {
          id
          name
          description
          tactic
          eldritch
          paramDefs
          supportModel
        }
      }
    }
  }
`;

export const CREATE_TOME_MUTATION = gql`
  mutation CreateTomeFromShell($input: CreateTomeInput!) {
    createTome(input: $input) {
      id
      name
      description
      author
      tactic
      supportModel
      eldritch
      paramDefs
    }
  }
`;

export const GET_OPERATOR_NOTES = gql`
  query GetOperatorNotes {
    operatorNotes {
      edges {
        node {
          id
          content
          createdAt
          lastModifiedAt
          author {
            id
            name
          }
          shells {
            edges {
              node {
                id
              }
            }
          }
        }
      }
    }
  }
`;

export const CREATE_OPERATOR_NOTE_MUTATION = gql`
  mutation CreateOperatorNoteFromShell($input: CreateOperatorNoteInput!) {
    createOperatorNote(input: $input) {
      id
      content
      createdAt
      lastModifiedAt
      author {
        id
        name
      }
      shells {
        edges {
          node {
            id
          }
        }
      }
    }
  }
`;

export const UPDATE_OPERATOR_NOTE_MUTATION = gql`
  mutation UpdateOperatorNoteFromShell($operatorNoteID: ID!, $input: UpdateOperatorNoteInput!) {
    updateOperatorNote(operatorNoteID: $operatorNoteID, input: $input) {
      id
      content
      createdAt
      lastModifiedAt
      author {
        id
        name
      }
      shells {
        edges {
          node {
            id
          }
        }
      }
    }
  }
`;



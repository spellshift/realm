import { ColorModeScript } from "@chakra-ui/react"
import * as React from "react"
import * as ReactDOM from "react-dom/client"
import { App } from "./App"
import reportWebVitals from "./reportWebVitals"
import * as serviceWorker from "./serviceWorker"
import { ApolloClient, InMemoryCache, ApolloProvider } from '@apollo/client';
import { relayStylePagination } from "@apollo/client/utilities";


const container = document.getElementById("root")
if (!container) throw new Error('Failed to find the root element');
const root = ReactDOM.createRoot(container);
const REACT_APP_API_ENDPOINT = process.env.REACT_APP_API_ENDPOINT ?? 'http://localhost:8000';


const cache = new InMemoryCache({
  typePolicies: {
    Query: {
      fields: {
        tasks: relayStylePagination(["where", "orderBy"]),
        quests: relayStylePagination(["where", "orderBy"]),
        hosts: relayStylePagination(["where", "orderBy"]),
      },
    },
    Asset: {
      fields: {
        tomes: relayStylePagination(),
        links: relayStylePagination(),
      },
    },
    Beacon: {
      fields: {
        tasks: relayStylePagination(),
        shells: relayStylePagination(),
      },
    },
    Builder: {
      fields: {
        buildTasks: relayStylePagination(),
      },
    },
    Host: {
      fields: {
        tags: relayStylePagination(),
        beacons: relayStylePagination(["where"]),
        files: relayStylePagination(["where", "orderBy"]),
        processes: relayStylePagination(["where", "orderBy"]),
        credentials: relayStylePagination(["where", "orderBy"]),
        screenshots: relayStylePagination(["orderBy"]),
      },
    },
    Portal: {
      fields: {
        activeUsers: relayStylePagination(),
      },
    },
    Quest: {
      fields: {
        tasks: relayStylePagination(["where", "orderBy"]),
      },
    },
    Repository: {
      fields: {
        tomes: relayStylePagination(),
      },
    },
    Shell: {
      fields: {
        activeUsers: relayStylePagination(),
        shellTasks: relayStylePagination(),
      },
    },
    Tag: {
      fields: {
        hosts: relayStylePagination(),
      },
    },
    Task: {
      fields: {
        shells: relayStylePagination(),
        reportedFiles: relayStylePagination(["where", "orderBy"]),
        reportedProcesses: relayStylePagination(["where", "orderBy"]),
        reportedCredentials: relayStylePagination(),
      },
    },
    Tome: {
      fields: {
        assets: relayStylePagination(),
        scheduledHosts: relayStylePagination(),
      },
    },
    User: {
      fields: {
        tomes: relayStylePagination(),
        activeShells: relayStylePagination(),
      },
    },
    Metrics: {
      keyFields: false,
      merge: true,
    },
  },
});

const client = new ApolloClient({
  uri: `${REACT_APP_API_ENDPOINT}/graphql`,
  cache: cache,
});

root.render(
  <React.StrictMode>
    <ApolloProvider client={client}>
      <ColorModeScript initialColorMode="dark" />
      <App />
    </ApolloProvider>
  </React.StrictMode>,
)

// If you want your app to work offline and load faster, you can change
// unregister() to register() below. Note this comes with some pitfalls.
// Learn more about service workers: https://cra.link/PWA
serviceWorker.unregister()

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals()

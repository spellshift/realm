import theme from "./theme";
import {
  ChakraProvider,
} from "@chakra-ui/react";
import './style.css';

import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom";
import 'react-virtualized/styles.css';
import { AuthorizationContextProvider } from "./context/AuthorizationContext";
import HostDetails from "./pages/host-details/HostDetails";
import { Dashboard } from "./pages/dashboard";
import Shell from "./pages/shell";
import { UserPreferencesContextProvider } from "./context/UserPreferences";
import { AdminPortal } from "./pages/admin/AdminPortal";
import Assets from "./pages/assets/Assets";
import { PageWrapper } from "./components/page-wrapper";
import Quests from "./pages/quests";
import Hosts from "./pages/hosts/Hosts";
import { Tasks } from "./pages/tasks";
import { Tomes } from "./pages/tomes/Tomes";
import Profile from "./pages/profile/Profile";


const router = createBrowserRouter([
  {
    path: "/",
    element: <PageWrapper />,
    children: [
      {
        index: true,
        element: <Dashboard />,
      },
      {
        path: "dashboard",
        element: <Dashboard />,
      },
      {
        path: "hosts",
        element: <Hosts />,
      },
      {
        path: "hosts/:hostId",
        element: <HostDetails />,
      },
      {
        path: "quests",
        element: <Quests />,
      },
      {
        path: "tasks/:questId",
        element: <Tasks />,
      },
      {
        path: "tasks",
        element: <Tasks />,
      },
      {
        path: "tomes",
        element: <Tomes />,
      },
      {
        path: "assets",
        element: <Assets />,
      },
      {
        path: "assets/build",
        element: <Navigate to="/assets" replace />,
      },
      {
        path: "admin",
        element: <AdminPortal />,
      },
      {
        path: "profile",
        element: <Profile />,
      },
      {
        path: "builder",
        element: <Navigate to="/admin?tab=profiles" replace />,
      },
      {
        path: "builder/new",
        element: <Navigate to="/assets" replace />,
      },
      {
        path: "shells",
        element: <Shell />,
      },
      {
        path: "shells/:shellId",
        element: <Shell />,
      },
      {
        path: "shell/:shellId",
        element: <Shell />,
      },
      {
        path: "shellv2/:shellId",
        element: <Shell />,
      },
    ]
  },
]);

export const App = () => {

  return (
    <ChakraProvider theme={theme}>
      <AuthorizationContextProvider>
        <UserPreferencesContextProvider>
            <RouterProvider router={router} />
        </UserPreferencesContextProvider>
      </AuthorizationContextProvider>
    </ChakraProvider>
  )
}

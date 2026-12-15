import { RouterProvider } from "@tanstack/react-router";
import { appRouter } from "./app-router";

export default function App() {
  return <RouterProvider router={appRouter} />;
}

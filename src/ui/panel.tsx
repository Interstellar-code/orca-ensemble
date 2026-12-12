import { createRoot } from "react-dom/client";
import { orca } from "./orca";
import { StagedSidebar } from "./panel/staged-shell";

try {
  orca().on("theme", ({ colorScheme }: { colorScheme: string }) => {
    document.documentElement.classList.toggle("light", colorScheme === "light");
    document.documentElement.classList.toggle("dark", colorScheme !== "light");
  });
} catch {
  // Older frames set the class themselves.
}
createRoot(document.getElementById("root")!).render(<StagedSidebar />);

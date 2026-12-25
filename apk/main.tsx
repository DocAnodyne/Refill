import { createRoot } from "react-dom/client";
import { RefillApp } from "@/components/refill-app";
import "@/styles.css";
 
const root = document.getElementById("root");
if (root) createRoot(root).render(<RefillApp />);

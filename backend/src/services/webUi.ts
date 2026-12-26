import fs from "fs";
import path from "path";

export const WEB_UI_DIR = path.join(__dirname, "../../public");

// The headless edition ships without the web pages and is used through the
// "racktemp" command (src/cli). Nothing else is different.
export const HAS_WEB_UI = fs.existsSync(path.join(WEB_UI_DIR, "index.html"));

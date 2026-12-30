import os from "os";
import path from "path";

import { TEMP_PATH } from "../paths";
import { PIPE_NAME, SOCKET_NAME } from "../constants";

// Windows pipes are global to the machine, independent of the test's TEMP.
function windowsPipe() {
  const id = process.env.PWEBM_TEST_PIPE_ID;
  if (id === undefined) return PIPE_NAME;
  if (!/^[a-f0-9-]{36}$/.test(id)) {
    throw new Error("Invalid PWEBM_TEST_PIPE_ID");
  }
  return `${PIPE_NAME}-test-${id}`;
}

export const SOCKET_FILE =
  os.platform() === "win32" ? windowsPipe() : path.join(TEMP_PATH, SOCKET_NAME);

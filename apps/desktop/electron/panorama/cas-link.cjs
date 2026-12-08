const fs = require("node:fs/promises");

function isCasLinkEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(env.KEAGENT_CAS_LINK?.trim());
}

async function linkOrCopy(
  source,
  target,
  { immutable = true, fsModule = fs } = {},
) {
  if (immutable && isCasLinkEnabled()) {
    if (process.platform === "darwin") {
      try {
        return await fsModule.copyFile(
          source,
          target,
          fsModule.constants.COPYFILE_FICLONE,
        );
      } catch (error) {
        if (
          !["EXDEV", "ENOTSUP", "ENOSYS", "EPERM", "EINVAL"].includes(
            error.code,
          )
        )
          throw error;
      }
    } else if (process.platform === "win32" || process.platform === "linux") {
      try {
        return await fsModule.link(source, target);
      } catch (error) {
        if (
          !["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EMLINK"].includes(
            error.code,
          )
        )
          throw error;
      }
    }
  }
  await fsModule.copyFile(source, target);
}

module.exports = { isCasLinkEnabled, linkOrCopy };

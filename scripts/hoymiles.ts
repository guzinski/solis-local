import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { accountFile, cloudClient } from "../src/hoymiles.ts";

const [user, password] = readFileSync(0, "utf8").split("\n");
const account = {user: user.trim(), password, sid: Number(process.argv[2])};
try {
  if (!account.user || !password) throw new Error("Preencha o login e a senha.");
  const client = cloudClient(account);
  const ids = await client.stations();
  if (!account.sid && ids.length === 1) account.sid = ids[0];
  if (!ids.includes(account.sid)) throw new Error("Execute npm run hoymiles -- ID. IDs disponíveis: " + ids.join(", "));
  const r = await client.read();
  console.log("Leitura S-Miles", r.acW ?? "—", "W •", r.todayKwh ?? "—", "kWh hoje");
  const tmp = accountFile + "." + process.pid;
  writeFileSync(tmp, JSON.stringify(account), {mode: 0o600, flag: "wx"});
  renameSync(tmp, accountFile);
  console.log("Conta salva localmente. Inicie ou reinicie o Solar Monitor.");
} catch (err) {
  console.error(err instanceof Error && err.constructor === Error && !("code" in err)
    ? err.message : "Falha na consulta ou gravação. Verifique a rede e as permissões locais.");
  process.exitCode = 1;
}

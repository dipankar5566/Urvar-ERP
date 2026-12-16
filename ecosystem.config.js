// PM2 supervision for the ERP. erp.urvarindia.com is a Cloudflare tunnel
// pointing at port 3001 on this machine, so this process IS production.
//
// IMPORTANT: cwd must be spelled "D:/Urvar-ERP" exactly. Windows treats path
// casing as insignificant, Turbopack does not — building or running from
// "D:/urvar-erp" loads two copies of Next's work-async-storage.external and
// every prerender dies with "Expected workStore to be initialized".
//
//   npx pm2 start ecosystem.config.js     start under supervision
//   npx pm2 logs urvar-erp                tail output
//   npx pm2 restart urvar-erp             restart after a code change
//   npx pm2 save                          persist across reboot
module.exports = {
  apps: [
    {
      name: "urvar-erp",
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3001",
      cwd: "D:/Urvar-ERP",
      // Next's dev server manages its own workers; PM2 clustering would try to
      // bind 3001 more than once.
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      // A crash-loop should back off rather than hammer the port.
      min_uptime: "30s",
      max_restarts: 10,
      restart_delay: 4000,
      // Never restart on file changes: this is a live site, and dev mode
      // already recompiles edited routes in place.
      watch: false,
      max_memory_restart: "2G",
      env: {
        NODE_ENV: "production",
      },
      error_file: "D:/Urvar-ERP/logs/erp-error.log",
      out_file: "D:/Urvar-ERP/logs/erp-out.log",
      merge_logs: true,
      time: true,
    },
    {
      // AI Voice Agent media server (Phase 5, unification roadmap — ported
      // from D:\urvar-crm\voice-agent\server.ts). Standalone WS process, not
      // part of the Next.js app — holds the wss:// endpoints Plivo's
      // <Stream> and the browser's live-assist panel connect to.
      //
      // DO NOT `pm2 start` this entry yet. CRM's own "urvar-voice-agent" PM2
      // app is still the live one answering real calls on port 3010 — that
      // cutover (stop CRM's, start this one on the same port, repoint
      // Plivo's answer URL) is Phase 6 scope and needs its own explicit
      // go-ahead, same as every other live-cutover step in this roadmap.
      // This entry exists now only so the config is ready when that happens,
      // same "prepare now, apply at cutover" pattern as every held migration
      // file. Uses a different port (3011) so starting it by mistake before
      // the cutover can never collide with the still-live CRM process.
      name: "urvar-voice-agent-erp",
      cwd: "D:/Urvar-ERP",
      script: "node_modules/tsx/dist/cli.mjs",
      args: "voice-agent/server.ts",
      exec_mode: "fork",
      instances: 1,
      watch: false,
      max_memory_restart: "1G",
      min_uptime: "30s",
      max_restarts: 10,
      restart_delay: 4000,
      env: {
        NODE_ENV: "production",
        VOICE_AGENT_PORT: "3011",
        // The PM2 Windows service runs under a different account than the
        // interactive ADMIN user — tsx's IPC-server bootstrap needs a TEMP
        // dir that account can actually write to (confirmed as a real
        // startup crash on CRM's own copy of this process).
        TEMP: "C:\\Windows\\Temp",
        TMP: "C:\\Windows\\Temp",
      },
      out_file: "D:/Urvar-ERP/logs/voice-agent-out.log",
      error_file: "D:/Urvar-ERP/logs/voice-agent-error.log",
    },
  ],
};

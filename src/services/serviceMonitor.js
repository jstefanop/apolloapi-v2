const { exec } = require('child_process');
const { promisify } = require('util');
const moment = require('moment');
const fs = require('fs');
const path = require('path');
const net = require('net');
const pubsub = require('../graphql/pubsub');
const TOPICS = require('../graphql/topics');

const execAsync = promisify(exec);

// Past this, a unit that keeps restarting without ever staying up is an error.
const AUTO_RESTART_ERROR_AFTER_MS = 90000;

class ServiceMonitor {
  constructor(knex, services) {
    this.knex = knex;
    this.services = services || {};
    this.monitoring = false;
    this.interval = null;
    this.config = this.loadConfig();
    this.checkInterval = this.config.checkInterval || 10000; // 10 seconds default
    this.systemdServices = this.config.services || [
      'apollo-miner',
      'node',
      'ckpool',
      'apollo-api',
      'apollo-ui-v2',
    ];

    // Mapping between systemd service names and database service names
    this.serviceMapping = {
      'apollo-miner': 'miner',
      ckpool: 'solo',
      node: 'node',
      'apollo-api': 'apollo-api',
      'apollo-ui-v2': 'apollo-ui-v2',
    };
  }

  // Load configuration from JSON file
  loadConfig() {
    try {
      const configPath = path.join(
        process.cwd(),
        'config',
        'service-monitor.json'
      );
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        console.log('Service monitor configuration loaded:', config);
        return config;
      }
    } catch (error) {
      console.error('Error loading service monitor configuration:', error);
    }

    // Default configuration
    return {
      enabled: true,
      checkInterval: 10000,
      services: [
        'apollo-miner',
        'node',
        'ckpool',
        'apollo-api',
        'apollo-ui-v2',
      ],
      // Development mode settings - only monitor core services without systemd
      developmentEnabled: true,
      developmentServices: ['apollo-miner', 'node', 'ckpool'],
      logLevel: 'info',
      autoStart: true,
      systemdIntegration: true,
    };
  }

  // Start monitoring
  async start() {
    if (!this.config.enabled) {
      console.log('Service monitor disabled in configuration');
      return;
    }

    if (this.monitoring) {
      console.log('Service monitor already active');
      return;
    }

    // In development mode, check if development monitoring is enabled
    if (this.isDevelopment()) {
      if (!this.config.developmentEnabled) {
        console.log(
          'Service monitor skipped in development environment - status managed by API calls only'
        );
        return;
      }
      // Use only development services (miner, node, solo) without systemd
      this.systemdServices = this.config.developmentServices || ['apollo-miner', 'node', 'ckpool'];
      console.log('Starting service monitor in DEVELOPMENT mode (no systemd, app-level checks only)...');
      console.log(`Monitoring services: ${this.systemdServices.join(', ')}`);
    } else {
      console.log('Starting service monitor...');
    }

    this.monitoring = true;

    // First immediate check
    try {
      await this.checkAllServices();
    } catch (error) {
      console.error('Error during initial service check:', error);
    }

    // Then periodic checks
    this.interval = setInterval(async () => {
      try {
        await this.checkAllServices();
      } catch (error) {
        console.error('Error during periodic service check:', error);
      }
    }, this.checkInterval);

    console.log(
      `Service monitor started with interval of ${this.checkInterval}ms`
    );
  }

  // Stop monitoring
  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.monitoring = false;
    console.log('Service monitor stopped');
  }

  // Get database service name from systemd service name
  getDatabaseServiceName(systemdServiceName) {
    return this.serviceMapping[systemdServiceName] || systemdServiceName;
  }

  // Check if we're in development environment
  isDevelopment() {
    return process.env.NODE_ENV === 'development';
  }

  // Check if Bitcoin node is remote (not localhost)
  async isRemoteNode() {
    const nodeHost = process.env.BITCOIN_NODE_HOST;

    // If NODE_ENV is development, always consider local
    if (this.isDevelopment()) {
      return false;
    }

    // If BITCOIN_NODE_HOST is not set or is localhost, it's local
    if (!nodeHost || nodeHost === '127.0.0.1' || nodeHost === 'localhost') {
      return false;
    }

    // If BITCOIN_NODE_HOST is set to a different IP, it's remote
    return true;
  }

  // Check network connectivity to remote node
  async checkRemoteNodeConnectivity() {
    const nodeHost = process.env.BITCOIN_NODE_HOST;
    const nodePort = process.env.BITCOIN_NODE_PORT || 8332;

    return new Promise((resolve) => {
      const socket = new net.Socket();
      const timeout = 5000; // 5 seconds timeout

      socket.setTimeout(timeout);

      socket.on('connect', () => {
        socket.destroy();
        resolve({ status: 'online', systemdStatus: 'connected' });
      });

      socket.on('timeout', () => {
        socket.destroy();
        resolve({ status: 'offline', systemdStatus: 'timeout' });
      });

      socket.on('error', () => {
        socket.destroy();
        resolve({ status: 'offline', systemdStatus: 'connection_failed' });
      });

      try {
        socket.connect(nodePort, nodeHost);
      } catch (error) {
        resolve({ status: 'offline', systemdStatus: 'connection_error' });
      }
    });
  }

  // Check status of a single service
  // This method now respects manual actions (CLI starts/stops) by detecting
  // discrepancies between actual status and requested_status, and updating
  // requested_status to reflect reality instead of fighting user actions.
  // When did this unit first show up in `activating (auto-restart)` in an
  // unbroken run of readings? null when it is not in that state now.
  async trackAutoRestart(serviceName, status) {
    this._autoRestartSince = this._autoRestartSince || {};
    if (status === 'activating') {
      try {
        const { stdout } = await execAsync(`systemctl show -p SubState --value ${serviceName}`);
        if (String(stdout || '').trim() === 'auto-restart') {
          if (!this._autoRestartSince[serviceName]) this._autoRestartSince[serviceName] = Date.now();
          return this._autoRestartSince[serviceName];
        }
      } catch (_) {}
    }
    delete this._autoRestartSince[serviceName];
    return null;
  }

  async checkServiceStatus(serviceName) {
    try {
      // Get database service name
      const dbServiceName = this.getDatabaseServiceName(serviceName);

      // In development mode, use application-level checks only (no systemd)
      if (this.isDevelopment()) {
        return await this.checkServiceStatusDevelopment(serviceName, dbServiceName);
      }

      // Special handling for Bitcoin node when it's remote
      if (serviceName === 'node' && (await this.isRemoteNode())) {
        const connectivity = await this.checkRemoteNodeConnectivity();
        await this.updateServiceStatus(
          dbServiceName,
          connectivity.status,
          null
        );
        return {
          serviceName: dbServiceName,
          status: connectivity.status,
          systemdStatus: connectivity.systemdStatus,
        };
      }

      // Standard systemctl check for local services
      let status;
      try {
        const { stdout, stderr } = await execAsync(`systemctl is-active ${serviceName}`);
        status = stdout.trim();
      } catch (error) {
        // `is-active` exits 3 for every state but active (inactive, activating,
        // deactivating, failed) and prints which one.
        status = String(error.stdout || '').trim() || (error.code === 3 ? 'inactive' : 'unknown');
      }

      // For miner and node, also check if they respond to API calls
      // This provides better status detection than just systemd.
      // A stopped unit's status comes from systemd alone, so it is not polled.
      let applicationOnline = null;
      if (
        (serviceName === 'apollo-miner' || serviceName === 'node') &&
        this.services &&
        status !== 'inactive' &&
        status !== 'failed'
      ) {
        try {
          if (serviceName === 'apollo-miner' && this.services.miner) {
            const minerStatus = await this.services.miner.checkOnline();
            applicationOnline = minerStatus?.online?.status;
          } else if (serviceName === 'node' && this.services.node) {
            const nodeStatus = await this.services.node.checkOnline();
            applicationOnline = nodeStatus?.online?.status;
          }
        } catch (error) {
          // RPC connection failed - mark as error so we don't show "online" 
          // when systemd is active but app can't connect (e.g., wrong port for testnet)
          console.log(`Application check failed for ${serviceName}: ${error.message}`);
          applicationOnline = 'rpc_error';
        }
      }

      // Get current requested status from database (needed for both status mapping and auto-start)
      const existing = await this.knex('service_status')
        .where({ service_name: dbServiceName })
        .first();

      // Map systemd status to internal status
      let mappedStatus = 'unknown';
      let requestedStatus = null;

      switch (status) {
        case 'active':
          mappedStatus = 'online';
          break;
        case 'inactive':
          mappedStatus = 'offline';
          break;
        case 'activating':
          mappedStatus = 'pending';
          break;
        case 'deactivating':
          mappedStatus = 'pending';
          break;
        case 'failed':
          // Check if this service was requested to be offline (stopped from UI)
          if (existing && existing.requested_status === 'offline') {
            // If service was stopped from UI, treat failed as offline
            mappedStatus = 'offline';
          } else {
            // Otherwise, treat failed as error
            mappedStatus = 'error';
          }
          break;
        default:
          mappedStatus = 'unknown';
      }

      // Detect manual actions FIRST using systemd status (source of truth for manual actions)
      // This ensures the UI reflects reality instead of fighting user actions
      let isWithinGracePeriod = false;
      
      if (existing) {
        // Get time since last request (if any)
        const currentTime = Date.now();
        const requestedAtTime = existing.requested_at 
          ? new Date(existing.requested_at).getTime() 
          : 0;
        const timeSinceRequest = currentTime - requestedAtTime;
        
        // Grace period for services to start/stop (don't interfere during this time)
        const startGracePeriod = 90000; // 60 seconds for service to become active
        const stopGracePeriod = 30000;   // 30 seconds for service to stop
        
        // MANUAL START: Systemd is active/activating but was requested to be offline
        // → User started it manually (CLI or other means)
        // BUT: Only if not within stop grace period (service might still be stopping)
        if (
          (status === 'active' || status === 'activating') &&
          existing.requested_status === 'offline'
        ) {
          // Check if service was recently requested to stop (within grace period)
          const isWithinStopGracePeriod = timeSinceRequest <= stopGracePeriod;
          const wasStopping = existing.status === 'pending';
          
          if (isWithinStopGracePeriod && wasStopping) {
            // Still within grace period and was stopping - don't interfere
            console.log(
              `⏳ Service ${serviceName} (${dbServiceName}) still stopping (${Math.round(timeSinceRequest/1000)}s since request)`
            );
            isWithinGracePeriod = true;
            mappedStatus = 'pending'; // Override to keep it pending
          } else {
            // Outside grace period or wasn't stopping - must be manual start
            console.log(
              `🔄 Service ${serviceName} (${dbServiceName}) started manually (systemd: ${status}) - updating requested_status to 'online'`
            );
            requestedStatus = 'online';
          }
        }
        // MANUAL STOP: Systemd is inactive but was requested to be online
        // → User stopped it manually (not a crash)
        // BUT: Only if not within grace period (service might still be starting)
        else if (
          status === 'inactive' &&
          existing.requested_status === 'online'
        ) {
          // Check if service was recently requested to start (within grace period)
          const isWithinStartGracePeriod = timeSinceRequest <= startGracePeriod;
          const wasStarting = existing.status === 'pending';
          
          if (isWithinStartGracePeriod && wasStarting) {
            // Still within grace period and was starting - don't interfere
            // Keep status as pending and don't change requested_status
            console.log(
              `⏳ Service ${serviceName} (${dbServiceName}) still starting (${Math.round(timeSinceRequest/1000)}s since request)`
            );
            isWithinGracePeriod = true;
            mappedStatus = 'pending'; // Override to keep it pending
          } else {
            // Outside grace period or wasn't starting - must be manual stop
            console.log(
              `🔄 Service ${serviceName} (${dbServiceName}) stopped manually (systemd: inactive) - updating requested_status to 'offline'`
            );
            requestedStatus = 'offline';
          }
        }
        // AUTO-RESTART: Service failed but was requested to be online
        // → Auto-restart if enabled
        else if (
          status === 'failed' &&
          existing.requested_status === 'online' &&
          this.config.autoStart
        ) {
          console.log(
            `🔄 Auto-restarting failed service ${serviceName} (${dbServiceName})`
          );
          try {
            // --no-block: a blocking restart would hold this check through the
            // whole start, and its late write would land over newer readings.
            await execAsync(`sudo systemctl restart --no-block ${serviceName}`);
            console.log(`✅ Successfully restarted service ${serviceName}`);
            // Override status to pending as it's restarting
            mappedStatus = 'pending';
          } catch (restartError) {
            console.error(
              `❌ Failed to auto-restart service ${serviceName}:`,
              restartError.message
            );
            mappedStatus = 'error';
          }
        }

        // A transition in flight is protected whatever systemd happens to say.
        // The branches above each guard only the one reading they expect — a
        // unit `inactive` while starting, `active` while stopping — so one
        // caught as `failed`, `deactivating`, or unreadable in the middle of a
        // transition was written straight through as a terminal status. The UI
        // then flashed "the pool is off" two seconds after someone pressed
        // Start. Measured locally: pending -> offline -> online inside three
        // seconds, with the panel reappearing in between.
        if (existing.status === 'pending' && existing.requested_status) {
          const wantsOnline = existing.requested_status === 'online';
          const window = wantsOnline ? startGracePeriod : stopGracePeriod;
          // Settle the moment reality matches the request instead of waiting
          // for the next tick to reason about it — the point of this is to be
          // quicker, not only quieter.
          // `failed` is systemd's terminal answer in both directions. Holding
          // it as pending would hide the only signal a misconfigured unit ever
          // gives: ckpool with a bad pool address fails in under a second, and
          // the user would watch a spinner for ninety seconds instead.
          const arrived =
            status === 'failed' ||
            (wantsOnline ? status === 'active' : status === 'inactive');

          if (!arrived && timeSinceRequest <= window) {
            isWithinGracePeriod = true;
            mappedStatus = 'pending';
          }
        }
      }

      // A ckpool that crashes on start sits in `activating (auto-restart)`
      // forever under Restart=always and never reaches `failed`, so the user
      // would see a spinner for good. Past the start grace window that is an
      // error. Limited to ckpool: miner and node have an application check that
      // already reports a unit that is up but not working.
      if (serviceName === 'ckpool') {
        const loopSince = await this.trackAutoRestart(serviceName, status);
        if (
          !isWithinGracePeriod &&
          loopSince !== null &&
          Date.now() - loopSince > AUTO_RESTART_ERROR_AFTER_MS
        ) {
          console.log(`${serviceName} has been in auto-restart for over ${AUTO_RESTART_ERROR_AFTER_MS / 1000}s: error`);
          mappedStatus = 'error';
        }
      }

      // Now determine final status for UI/DB
      // Priority: grace period > application status > systemd mapped status
      let finalStatus;
      
      // If within grace period, keep as pending regardless of other checks
      if (isWithinGracePeriod) {
        finalStatus = 'pending';
      }
      // Special handling for services with application check (miner, node)
      else if (applicationOnline) {
        // Still stopping, whatever the application says: a node flushing to
        // disk stops answering RPC well before the unit is down.
        if (status === 'deactivating') {
          finalStatus = 'pending';
        }
        // If systemd says active but RPC connection failed, it's a config error
        // (e.g., wrong port for testnet, wrong credentials, etc.)
        else if ((status === 'active' || status === 'activating') && 
            applicationOnline === 'rpc_error') {
          finalStatus = 'error';
        }
        // If systemd says active but app says offline/pending, service is probably starting up
        else if ((status === 'active' || status === 'activating') && 
            (applicationOnline === 'offline' || applicationOnline === 'error')) {
          finalStatus = 'pending';
        }
        // If systemd says inactive/failed, trust that over app status
        else if (status === 'inactive' || status === 'failed') {
          finalStatus = mappedStatus;
        }
        // Otherwise use app status (most accurate)
        else {
          finalStatus = applicationOnline;
        }
      } else {
        // No application check, use systemd mapped status
        finalStatus = mappedStatus;
      }

      // Update database with final status
      await this.updateServiceStatus(
        dbServiceName,
        finalStatus,
        requestedStatus
      );

      return {
        serviceName: dbServiceName,
        status: finalStatus,
        systemdStatus: status,
      };
    } catch (error) {
      console.error(`Error checking service ${serviceName}:`, error.message);
      console.error(`Error stack for ${serviceName}:`, error.stack);
      // Only mark as unknown if there's a real error (not systemctl exit codes)
      const dbServiceName = this.getDatabaseServiceName(serviceName);
      await this.updateServiceStatus(dbServiceName, 'unknown', null);
      return {
        serviceName: dbServiceName,
        status: 'unknown',
        systemdStatus: 'error',
      };
    }
  }

  // Check service status in development mode (no systemd, app-level checks only)
  async checkServiceStatusDevelopment(serviceName, dbServiceName) {
    try {
      let status = 'unknown';
      let checkMethod = 'none';

      // Use application-level checks for each service
      if (serviceName === 'apollo-miner' && this.services?.miner) {
        try {
          const minerStatus = await this.services.miner.checkOnline();
          status = minerStatus?.online?.status || 'unknown';
          checkMethod = 'miner.checkOnline()';
        } catch (error) {
          console.log(`Dev check: miner checkOnline failed: ${error.message}`);
          status = 'offline';
          checkMethod = 'miner.checkOnline() failed';
        }
      } else if (serviceName === 'node' && this.services?.node) {
        try {
          const nodeStatus = await this.services.node.checkOnline();
          status = nodeStatus?.online?.status || 'unknown';
          checkMethod = 'node.checkOnline()';
        } catch (error) {
          console.log(`Dev check: node checkOnline failed: ${error.message}`);
          status = 'offline';
          checkMethod = 'node.checkOnline() failed';
        }
      } else if (serviceName === 'ckpool' && this.services?.solo) {
        try {
          const soloStatus = await this.services.solo.getStatus();
          // Map solo status to our standard status
          if (soloStatus === 'active' || soloStatus === 'running') {
            status = 'online';
          } else if (soloStatus === 'inactive' || soloStatus === 'stopped') {
            status = 'offline';
          } else {
            status = soloStatus || 'unknown';
          }
          checkMethod = 'solo.getStatus()';
        } catch (error) {
          console.log(`Dev check: solo getStatus failed: ${error.message}`);
          status = 'offline';
          checkMethod = 'solo.getStatus() failed';
        }
      }

      // Grace period: don't downgrade a status that was explicitly set by an action
      // (e.g., miner.start() sets DB to 'online', but checkOnline() still returns
      // 'pending' because the stats file hasn't been written yet).
      const existing = await this.knex('service_status')
        .where({ service_name: dbServiceName })
        .first();

      if (existing && existing.requested_at) {
        // requested_at holds milliseconds. Node binds a Date to this column as
        // an integer and reading it back works either way, but jest runs under
        // jsdom, where a jsdom Date fails knex's cross-realm instanceof check
        // and is bound as the string "[object Object]" — so a Date written by a
        // service is readable on a device and unreadable in the suite. Writing
        // the number everywhere keeps the two honest with each other.
        const timeSinceRequest = Date.now() - new Date(existing.requested_at).getTime();
        const startGracePeriod = 45000; // 45 s — service has been explicitly started
        const stopGracePeriod  = 20000; // 20 s — service has been explicitly stopped

        // Don't overwrite 'online' with 'pending' right after start()
        if (
          existing.requested_status === 'online' &&
          existing.status === 'online' &&
          status === 'pending' &&
          timeSinceRequest <= startGracePeriod
        ) {
          status = 'online';
        }

        // Don't overwrite 'offline' with 'pending' right after stop()
        if (
          existing.requested_status === 'offline' &&
          existing.status === 'offline' &&
          status === 'pending' &&
          timeSinceRequest <= stopGracePeriod
        ) {
          status = 'offline';
        }

        // And don't call a transition finished before it is. The two rules
        // above only stop a settled status being dragged back to pending; this
        // is the opposite direction, and it is the one that showed: a check
        // reporting "offline" two seconds into a start is the pool not being up
        // *yet*, and writing it through made the panel reappear mid-start.
        //
        // The production path has the same shape but not the same numbers: 45s
        // and 20s here against 90s and 30s there, and 'error' here where
        // systemd says 'failed'. The windows differ because these checks ask
        // the application directly and settle sooner — but it does mean a
        // transition still protected on a device can be released early in
        // development, so a flap seen on hardware may not reproduce locally.
        // If that ever bites, make the windows equal before assuming anything
        // else changed.
        if (existing.status === 'pending' && existing.requested_status) {
          const wantsOnline = existing.requested_status === 'online';
          const window = wantsOnline ? startGracePeriod : stopGracePeriod;
          // 'error' is this path's terminal failure, as `failed` is systemd's.
          const arrived =
            status === 'error' ||
            (wantsOnline ? status === 'online' : status === 'offline');

          if (!arrived && timeSinceRequest <= window) status = 'pending';
        }
      }

      // Update database with the status
      await this.updateServiceStatus(dbServiceName, status, null);

      return {
        serviceName: dbServiceName,
        status,
        systemdStatus: `dev:${checkMethod}`,
      };
    } catch (error) {
      console.error(`Error in dev check for ${serviceName}:`, error.message);
      await this.updateServiceStatus(dbServiceName, 'unknown', null);
      return {
        serviceName: dbServiceName,
        status: 'unknown',
        systemdStatus: 'dev:error',
      };
    }
  }

  // Check all services
  async checkAllServices() {
    try {
      const promises = this.systemdServices.map((service) =>
        this.checkServiceStatus(service)
      );
      const results = await Promise.all(promises);

      // Service-status summary and discrepancy report — dev-only. In production
      // it ran every 10s: the summary alone is ~8 lines a cycle (~69k lines/day
      // onto the device's eMMC), and the discrepancy check does one DB query per
      // service each time, all just to print. The monitor reconciles state in
      // checkServiceStatus; this block only reported it, so silencing it costs
      // nothing operationally.
      if (process.env.NODE_ENV === 'development') {
        console.log('Service Status:');
        for (const result of results) {
          console.log(`  - ${result.serviceName}: ${result.status} (systemd: ${result.systemdStatus})`);
        }

        const discrepancies = [];
        for (const result of results) {
          const dbRecord = await this.knex('service_status')
            .where({ service_name: result.serviceName })
            .first();
          if (dbRecord && dbRecord.requested_status && dbRecord.requested_status !== result.status) {
            discrepancies.push({
              service: result.serviceName,
              requested: dbRecord.requested_status,
              actual: result.status,
            });
          }
        }

        if (discrepancies.length > 0) {
          console.log('⚠️  Discrepancies:');
          for (const d of discrepancies) {
            console.log(`  - ${d.service}: requested=${d.requested}, actual=${d.actual}`);
          }
        }
      }

      return results;
    } catch (error) {
      console.error('Error checking services:', error);
      console.error('Error stack:', error.stack);
    }
  }

  // Update service status in database
  async updateServiceStatus(serviceName, status, requestedStatus = null) {
    try {
      const now = Date.now();

      // Check if record already exists for this service
      const existing = await this.knex('service_status')
        .where({ service_name: serviceName })
        .first();

      if (existing) {
        // Update only if status changed
        if (existing.status !== status) {
          // Preserve existing requested_status if not explicitly provided
          const finalRequestedStatus =
            requestedStatus !== null
              ? requestedStatus
              : existing.requested_status;
          const finalRequestedAt =
            requestedStatus !== null
              ? requestedStatus
                ? now
                : null
              : existing.requested_at;

          await this.knex('service_status')
            .where({ service_name: serviceName })
            .update({
              status: status,
              last_checked: now,
              requested_status: finalRequestedStatus,
              requested_at: finalRequestedAt,
            });

          console.log(
            `Service ${serviceName} updated: ${existing.status} -> ${status}`
          );

          // Push updated services list to all WebSocket subscribers.
          // Use fieldsMapping so column names are camelCase (serviceName etc.)
          // matching what the GraphQL StatusData type and frontend selector expect.
          try {
            const fieldsMapping = [
              'id',
              'service_name as serviceName',
              'status',
              'requested_status as requestedStatus',
              'requested_at as requestedAt',
              'last_checked as lastChecked',
            ];
            const rows = await this.knex('service_status').select(fieldsMapping);
            const toUtc = (ts) => ts ? require('moment')(Number(ts)).utc().format() : null;
            const allServices = rows.map((row) => ({
              ...row,
              lastChecked: toUtc(row.lastChecked),
              requestedAt: toUtc(row.requestedAt),
            }));
            pubsub.publish(TOPICS.SERVICES, {
              services: { result: { data: allServices }, error: null },
            });
          } catch (pubErr) {
            console.error('Error publishing services update:', pubErr.message);
          }
        } else {
          // Update only the last checked timestamp
          await this.knex('service_status')
            .where({ service_name: serviceName })
            .update({
              last_checked: now,
            });
        }
      } else {
        // Create new record
        await this.knex('service_status').insert({
          service_name: serviceName,
          status: status,
          requested_status: requestedStatus,
          requested_at: requestedStatus ? now : null,
          last_checked: now,
        });

        console.log(
          `New service ${serviceName} registered with status: ${status}`
        );
      }
    } catch (error) {
      console.error(`Error updating database for ${serviceName}:`, error);
    }
  }

  // Get current status of all services
  async getCurrentStatuses() {
    try {
      const promises = this.systemdServices.map((service) =>
        this.checkServiceStatus(service)
      );
      return await Promise.all(promises);
    } catch (error) {
      console.error('Error getting current statuses:', error);
      return [];
    }
  }

  // Force immediate check
  async forceCheck() {
    console.log('Forcing service check...');
    return await this.checkAllServices();
  }

  // Reload configuration
  reloadConfig() {
    this.config = this.loadConfig();
    this.checkInterval = this.config.checkInterval || 10000;
    this.systemdServices = this.config.services || this.systemdServices;

    if (this.monitoring && this.interval) {
      // Restart monitor with new configuration
      this.stop();
      this.start();
    }

    console.log('Service monitor configuration reloaded');
  }

  // Get remote node information for debugging
  async getRemoteNodeInfo() {
    if (this.isDevelopment()) {
      return {
        isRemote: false,
        isDevelopment: true,
        message: 'Development environment - service monitor disabled',
      };
    }

    const isRemote = await this.isRemoteNode();
    if (!isRemote) {
      return { isRemote: false, message: 'Node is local' };
    }

    return {
      isRemote: true,
      host: process.env.BITCOIN_NODE_HOST,
      port: process.env.BITCOIN_NODE_PORT || 8332,
      message: `Monitoring remote node at ${process.env.BITCOIN_NODE_HOST}:${
        process.env.BITCOIN_NODE_PORT || 8332
      }`,
    };
  }
}

module.exports = (knex, services) => new ServiceMonitor(knex, services);

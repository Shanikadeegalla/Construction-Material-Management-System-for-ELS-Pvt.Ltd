import dns from 'dns';
import mongoose from 'mongoose';
import { seedDatabase } from '../utils/seeder.js';
import { restoreUploads } from '../utils/fileStore.js';

// Old seeder used role names that never matched the real userModel.js role enum
// (StoreOfficer/SiteStorekeeper vs. the actual MainStoreOfficer/SiteStoreOfficer).
// Any Role/Permission documents created under those stale names are renamed here
// so the permission matrix actually matches the roles real users have.
const ROLE_RENAMES = [
  ['StoreOfficer', 'MainStoreOfficer'],
  ['SiteStorekeeper', 'SiteStoreOfficer']
];

// PurchaseOfficer was consolidated into PurchaseManager (which already carries
// every permission PurchaseOfficer had, plus more). Users were migrated below;
// this purges the leftover Role/Permission rows so the role stops showing up
// as a separate profile in Roles & Permissions.
const removeDeprecatedPurchaseOfficerRole = async () => {
  const Role = (await import('../models/Role.js')).default;
  const Permission = (await import('../models/Permission.js')).default;

  const deletedRole = await Role.deleteOne({ name: 'PurchaseOfficer' });
  const deletedPerms = await Permission.deleteMany({ role: 'PurchaseOfficer' });

  if (deletedRole.deletedCount > 0 || deletedPerms.deletedCount > 0) {
    console.log(`[Migration] Removed deprecated PurchaseOfficer role (${deletedRole.deletedCount} role, ${deletedPerms.deletedCount} permission entries).`);
  }
};

const fixStaleRoleNames = async () => {
  const Role = (await import('../models/Role.js')).default;
  const Permission = (await import('../models/Permission.js')).default;

  for (const [oldName, newName] of ROLE_RENAMES) {
    const oldRole = await Role.findOne({ name: oldName });
    if (oldRole) {
      const newRoleExists = await Role.findOne({ name: newName });
      if (newRoleExists) {
        await Role.deleteOne({ _id: oldRole._id });
      } else {
        oldRole.name = newName;
        await oldRole.save();
      }
      console.log(`[Migration] Renamed Role "${oldName}" to "${newName}"`);
    }

    const oldPerms = await Permission.find({ role: oldName });
    for (const perm of oldPerms) {
      const newPermExists = await Permission.findOne({ role: newName, module: perm.module });
      if (newPermExists) {
        await Permission.deleteOne({ _id: perm._id });
      } else {
        perm.role = newName;
        await perm.save();
      }
    }
    if (oldPerms.length > 0) {
      console.log(`[Migration] Renamed ${oldPerms.length} Permission entries from "${oldName}" to "${newName}"`);
    }
  }
};

const runPostConnectTasks = async () => {
  if (process.env.VERCEL && process.env.RUN_STARTUP_TASKS !== 'true') {
    return;
  }

  try {
    await fixStaleRoleNames();
  } catch (err) {
    console.error('[Migration Error - role/permission rename]:', err.message);
  }

  try {
    await removeDeprecatedPurchaseOfficerRole();
  } catch (err) {
    console.error('[Migration Error - remove PurchaseOfficer role]:', err.message);
  }

  await seedDatabase();

  try {
    const { ensureDefaultUsersExist } = await import('../scripts/verifyAndSeedUsers.js');
    const userSummary = await ensureDefaultUsersExist();
    console.log('[Auth Seeder] Default accounts checked (existing users are never changed):');
    console.table(userSummary);
  } catch (err) {
    console.error('[Auth Seeder Error]:', err.message);
  }

  // Demo Site Store records overwrite and delete data, so they are loaded only on request
  // (set SEED_DEMO_DATA=true in .env for a fresh demo database).
  if (process.env.SEED_DEMO_DATA === 'true') {
    try {
      const { seedSiteStoreDemoData } = await import('../scripts/seedSiteStoreDummyData.js');
      await seedSiteStoreDemoData();
    } catch (err) {
      console.error('[SiteStore Demo Seeder Error]:', err.message);
    }
  }

  try {
    const User = (await import('../models/userModel.js')).default;
    const result = await User.updateMany({ role: 'PurchaseOfficer' }, { role: 'PurchaseManager' });
    if (result.modifiedCount > 0) {
      console.log(`[Migration] Migrated ${result.modifiedCount} users from PurchaseOfficer to PurchaseManager in userModel.`);
    }
  } catch (err) {
    console.error('[Migration Error - userModel]:', err.message);
  }

  try {
    const User = (await import('../models/userModel.js')).default;
    for (const [oldName, newName] of ROLE_RENAMES) {
      const result = await User.updateMany({ role: oldName }, { role: newName });
      if (result.modifiedCount > 0) {
        console.log(`[Migration] Migrated ${result.modifiedCount} users from ${oldName} to ${newName} in userModel.`);
      }
    }
  } catch (err) {
    console.error('[Migration Error - userModel store role rename]:', err.message);
  }
};

let connectPromise = null;
let retryTimer = null;
let postConnectStarted = false;

const publicResolver = new dns.Resolver();
publicResolver.setServers(['8.8.8.8', '1.1.1.1']);

// Fallback DNS lookup: uses public DNS (8.8.8.8 / 1.1.1.1) when the local/hotspot
// OS resolver fails with ENOTFOUND on MongoDB Atlas shard hostnames.
const fallbackDnsLookup = (hostname, options, callback) => {
  const opts = typeof options === 'function' ? {} : (options || {});
  const cb = typeof options === 'function' ? options : callback;
  const wantAll = Boolean(opts.all);

  dns.lookup(hostname, opts, (err, address, family) => {
    if (!err) return cb(null, address, family);
    publicResolver.resolve4(hostname, (rErr, addresses) => {
      if (rErr || !addresses?.length) return cb(err);
      if (wantAll) {
        return cb(null, addresses.map((addr) => ({ address: addr, family: 4 })));
      }
      return cb(null, addresses[0], 4);
    });
  });
};

mongoose.connection.on('disconnected', () => {
  connectPromise = null;
});

const triggerPostConnectOnce = () => {
  if (postConnectStarted) return;
  postConnectStarted = true;
  restoreUploads().catch(err => console.error('[FileStore] Restore failed:', err.message));
  runPostConnectTasks().catch(err => console.error('[PostConnect Error]:', err.message));
};

const connectDB = async ({ throwOnError = false } = {}) => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (connectPromise) {
    try {
      return await connectPromise;
    } catch (err) {
      if (throwOnError) throw err;
      return null;
    }
  }

  const primaryUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/ConstructionDB';
  const localUri = 'mongodb://127.0.0.1:27017/ConstructionDB';
  const allowLocalFallback = process.env.ALLOW_LOCAL_FALLBACK === 'true';
  const connectOptions = {
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    family: 4,
    lookup: fallbackDnsLookup
  };

  connectPromise = (async () => {
    try {
      let conn;
      try {
        conn = await mongoose.connect(primaryUri, connectOptions);
      } catch (firstErr) {
        const isSrvDnsError =
          primaryUri.startsWith('mongodb+srv://') &&
          (firstErr?.syscall === 'querySrv' ||
            /querySrv|ENOTFOUND|ECONNREFUSED|ESERVFAIL|ETIMEOUT/i.test(firstErr?.message || ''));

        if (!isSrvDnsError) throw firstErr;

        console.warn(`[DB Notice] SRV DNS lookup failed (${firstErr.message}). Retrying with public DNS (8.8.8.8, 1.1.1.1)...`);
        dns.setServers(['8.8.8.8', '1.1.1.1']);
        conn = await mongoose.connect(primaryUri, connectOptions);
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      console.log(`MongoDB Connected: ${conn.connection.host}`);
      triggerPostConnectOnce();
      return conn.connection;
    } catch (error) {
      console.error(`Primary MongoDB connection error: ${error.message}`);

      if (primaryUri !== localUri && allowLocalFallback) {
        try {
          console.warn(`[DB Warning] Primary MongoDB failed. ALLOW_LOCAL_FALLBACK is enabled; attempting connection to local database: ${localUri}`);
          const conn = await mongoose.connect(localUri, { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 10000, family: 4 });
          if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
          console.log(`MongoDB Connected (Local Fallback): ${conn.connection.host}`);
          triggerPostConnectOnce();
          return conn.connection;
        } catch (localErr) {
          console.error(`Local MongoDB fallback connection error: ${localErr.message}`);
        }
      } else if (primaryUri !== localUri && !allowLocalFallback) {
        console.warn(`[DB Notice] Local MongoDB fallback is disabled to prevent database divergence. (Set ALLOW_LOCAL_FALLBACK=true in .env if local offline mode is intended)`);
      } else {
        console.warn(`Please ensure MongoDB is running on 127.0.0.1:27017, or configure MONGO_URI in your backend/.env file.`);
      }

      if (!process.env.VERCEL && !retryTimer) {
        console.log('Retrying MongoDB connection in 5 seconds...');
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connectDB();
        }, 5000);
      }

      throw error;
    } finally {
      if (mongoose.connection.readyState !== 1) {
        connectPromise = null;
      }
    }
  })();

  try {
    return await connectPromise;
  } catch (err) {
    if (throwOnError) throw err;
    return null;
  }
};

export const ensureDBConnection = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }
  return connectDB({ throwOnError: true });
};

export default connectDB;

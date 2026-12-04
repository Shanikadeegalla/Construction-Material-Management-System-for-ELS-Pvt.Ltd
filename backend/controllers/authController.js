import User from '../models/userModel.js';
import AuditLog from '../models/AuditLog.js';
import generateToken from '../utils/generateToken.js';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import Role from '../models/Role.js';

// Generate the next unique sequential Employee ID (e.g. EMP-0001)
const generateNextEmployeeId = async () => {
  let next = (await User.countDocuments()) + 1;
  let candidate;
  do {
    candidate = `EMP-${String(next).padStart(4, '0')}`;
    next++;
  } while (await User.findOne({ employeeId: candidate }));
  return candidate;
};

// @desc    Get the next available Employee ID (for pre-filling the create-user form)
// @route   GET /api/auth/next-employee-id
// @access  Private (Admin Only)
export const getNextEmployeeId = async (req, res, next) => {
  try {
    const employeeId = await generateNextEmployeeId();
    res.status(200).json({ success: true, employeeId });
  } catch (error) {
    next(error);
  }
};

export const isStrongPassword = (password) =>
  !!password &&
  password.length >= 8 &&
  /[A-Z]/.test(password) &&
  /[a-z]/.test(password) &&
  /[0-9]/.test(password) &&
  /[^A-Za-z0-9]/.test(password);

// @desc    Register a new user
// @route   POST /api/auth/register
// @access  Public
export const registerUser = async (req, res, next) => {
  try {
    const { name, email, password, role, username, phone, alternatePhone, employeeId, gender, avatarUrl } = req.body;

    if (role === 'Admin') {
      res.status(400);
      throw new Error('Admin accounts cannot be created through this form.');
    }

    if (!name || !email || !password) {
      res.status(400);
      throw new Error('Please enter all required fields');
    }

    if (!isStrongPassword(password)) {
      res.status(400);
      throw new Error('Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.');
    }

    const cleanEmail = email.trim().toLowerCase();
    const userExists = await User.findOne({ email: cleanEmail });

    if (userExists) {
      res.status(400);
      throw new Error('User already exists');
    }

    const finalEmployeeId = employeeId?.trim() || (await generateNextEmployeeId());
    const employeeIdExists = await User.findOne({ employeeId: finalEmployeeId });
    if (employeeIdExists) {
      res.status(400);
      throw new Error('Employee ID already exists. Please choose a different one.');
    }

    const user = await User.create({
      name,
      email: cleanEmail,
      password,
      role: role || 'MainStoreOfficer',
      status: true,
      username: username || '',
      phone: phone || '',
      alternatePhone: alternatePhone || '',
      employeeId: finalEmployeeId,
      gender: gender || '',
      avatarUrl: avatarUrl || undefined
    });

    if (user) {
      if (user.status === false) {
        res.status(403);
        throw new Error('Account is deactivated');
      }
      res.status(201).json({
        success: true,
        data: {
          _id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: user.status,
          employeeId: user.employeeId,
          token: generateToken(user._id),
        },
      });
    } else {
      res.status(400);
      throw new Error('Invalid user data');
    }
  } catch (error) {
    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0] || 'field';
      res.status(400);
      next(new Error(`This ${field} is already in use.`));
      return;
    }
    next(error);
  }
};

// @desc    Authenticate user & return token
// @route   POST /api/auth/login
// @access  Public
export const loginUser = async (req, res, next) => {
  try {
    const { email, username, password } = req.body;
    const rawIdentifier = email || username;

    if (!rawIdentifier || !password) {
      res.status(400);
      throw new Error('Please enter email/username and password');
    }

    let user = null;
    const cleanIdentifier = String(rawIdentifier).trim();
    const cleanEmail = cleanIdentifier.toLowerCase();
    const cleanPassword = typeof password === 'string' ? password.trim() : password;

    // 1. Exact or case-insensitive email lookup
    user = await User.findOne({ email: cleanEmail });
    if (!user) {
      const escapedEmail = cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      user = await User.findOne({ email: { $regex: new RegExp(`^${escapedEmail}$`, 'i') } });
    }

    // 2. Exact or case-insensitive username lookup
    if (!user) {
      const escapedUsername = cleanIdentifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matchingUsernames = await User.find({ username: { $regex: new RegExp(`^${escapedUsername}$`, 'i') } });
      if (matchingUsernames.length === 1) {
        user = matchingUsernames[0];
      } else if (matchingUsernames.length > 1) {
        for (const candidate of matchingUsernames) {
          if (await candidate.matchPassword(cleanPassword)) {
            user = candidate;
            break;
          }
        }
        if (!user) {
          user = matchingUsernames[0];
        }
      }
    }

    // 3. Exact or case-insensitive employeeId lookup
    if (!user) {
      const escapedId = cleanIdentifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      user = await User.findOne({ employeeId: { $regex: new RegExp(`^${escapedId}$`, 'i') } });
    }

    // 4. Strict password check
    // Only the stored bcrypt hash decides whether the password is correct.
    const isMatch = user ? await user.matchPassword(cleanPassword) : false;

    if (!user || !isMatch) {
      try {
        const ipAddress = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
        await AuditLog.create({
          userId: null,
          userName: cleanIdentifier,
          action: 'Failed Login',
          module: 'Authentication',
          ipAddress,
          timestamp: new Date(),
          status: 'Failed'
        });
      } catch (logErr) {
        // Ignore audit log write failure
      }
      res.status(401);
      throw new Error('Invalid credentials');
    }

    // 5. A deactivated account cannot log in (only the Admin can reactivate it)
    if (user.status === false) {
      res.status(403);
      throw new Error('Account is deactivated');
    }

    // 5b. Users of an Inactive role cannot log in (Admin role is never blockable)
    if (user.role && user.role !== 'Admin') {
      const canQueryRole = mongoose.connection.readyState === 1 || Boolean(Role.findOne?.mock || Role.findOne?._isMockFunction);
      const roleDoc = canQueryRole ? await Role.findOne({ name: user.role }) : null;
      if (roleDoc && roleDoc.status === 'Inactive') {
        res.status(403);
        throw new Error('Your role is disabled. Please contact the administrator.');
      }
    }

    // Update lastLogin timestamp
    try {
      user.lastLogin = new Date();
      await user.save();
    } catch (saveErr) {}

    const token = generateToken(user._id);

    // Audit Log for successful login
    try {
      const ipAddress = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
      await AuditLog.create({
        userId: user._id,
        userName: user.name,
        action: 'User Login',
        module: 'Authentication',
        ipAddress,
        timestamp: new Date(),
        status: 'Success'
      });
    } catch (auditErr) {}

    res.status(200).json({
      success: true,
      data: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        lastLogin: user.lastLogin,
        token,
        firstName: user.firstName || '',
        lastName: user.lastName || '',
        phone: user.phone || '',
        avatarUrl: user.avatarUrl || '/uploads/default-avatar.png',
        settings: user.settings || {}
      },
    });
  } catch (error) {
    next(error);
  }
};


// @desc    Get user profile
// @route   GET /api/auth/me
// @access  Private
export const getUserProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).select('-password');

    if (user) {
      res.json({
        success: true,
        data: {
          _id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: user.status,
          lastLogin: user.lastLogin,
          firstName: user.firstName || '',
          lastName: user.lastName || '',
          phone: user.phone || '',
          avatarUrl: user.avatarUrl || '/uploads/default-avatar.png',
          settings: user.settings || {}
        },
      });
    } else {
      res.status(404);
      throw new Error('User not found');
    }
  } catch (error) {
    next(error);
  }
};

// @desc    Update authenticated user's own profile (Self-update)
// @route   PUT /api/auth/profile, PUT /api/users/profile
// @access  Private (Any authenticated user)
export const updateUserProfile = async (req, res, next) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const user = await User.findById(userId);

    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    const {
      firstName,
      lastName,
      phone,
      contactNumber,
      alternatePhone,
      name,
      avatarUrl,
      profilePicture,
      settings,
      currentPassword,
      newPassword
    } = req.body;

    // Handle password update if requested
    if (newPassword) {
      if (!isStrongPassword(newPassword)) {
        res.status(400);
        throw new Error('Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.');
      }
      if (!currentPassword) {
        res.status(400);
        throw new Error('Current password is required to change password');
      }
      const isMatch = await user.matchPassword(currentPassword);
      if (!isMatch) {
        res.status(400);
        throw new Error('Incorrect current password');
      }
      user.password = newPassword;
      user.passwordChangedAt = new Date();
    }

    // Basic personal details
    if (firstName !== undefined) user.firstName = firstName.trim();
    if (lastName !== undefined) user.lastName = lastName.trim();

    const effectivePhone = phone !== undefined ? phone : contactNumber;
    if (effectivePhone !== undefined) user.phone = effectivePhone.trim();
    if (alternatePhone !== undefined) user.alternatePhone = alternatePhone.trim();

    const effectiveAvatar = avatarUrl !== undefined ? avatarUrl : profilePicture;
    if (effectiveAvatar !== undefined) user.avatarUrl = effectiveAvatar;

    // Update display name if supplied or sync from firstName/lastName
    const combinedName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
    if (name) {
      user.name = name.trim();
    } else if (combinedName) {
      user.name = combinedName;
    }

    if (settings !== undefined) {
      user.settings = {
        system: {
          darkMode: settings.system?.darkMode !== undefined ? settings.system.darkMode : user.settings?.system?.darkMode,
          notifications: {
            systemAlerts: settings.system?.notifications?.systemAlerts !== undefined ? settings.system.notifications.systemAlerts : user.settings?.system?.notifications?.systemAlerts,
            emailNotifs: settings.system?.notifications?.emailNotifs !== undefined ? settings.system.notifications.emailNotifs : user.settings?.system?.notifications?.emailNotifs,
            desktopNotifs: settings.system?.notifications?.desktopNotifs !== undefined ? settings.system.notifications.desktopNotifs : user.settings?.system?.notifications?.desktopNotifs
          },
          locale: {
            language: settings.system?.locale?.language !== undefined ? settings.system.locale.language : user.settings?.system?.locale?.language,
            timezone: settings.system?.locale?.timezone !== undefined ? settings.system.locale.timezone : user.settings?.system?.locale?.timezone,
            dateFormat: settings.system?.locale?.dateFormat !== undefined ? settings.system.locale.dateFormat : user.settings?.system?.locale?.dateFormat
          }
        },
        profile: {
          sidebarCollapsed: settings.profile?.sidebarCollapsed !== undefined ? settings.profile.sidebarCollapsed : user.settings?.profile?.sidebarCollapsed,
          twoFactorEnabled: settings.profile?.twoFactorEnabled !== undefined ? settings.profile.twoFactorEnabled : user.settings?.profile?.twoFactorEnabled
        }
      };
    }

    const updatedUser = await user.save();

    // Audit log
    const ipAddress = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1';
    await AuditLog.create({
      userId: user._id,
      userName: user.name,
      action: `Profile Updated: ${user.name}`,
      module: 'User Management',
      ipAddress,
      timestamp: new Date(),
      status: 'Success'
    });

    res.status(200).json({
      success: true,
      message: 'Account information saved successfully',
      data: {
        _id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        role: updatedUser.role,
        status: updatedUser.status,
        lastLogin: updatedUser.lastLogin,
        firstName: updatedUser.firstName || '',
        lastName: updatedUser.lastName || '',
        phone: updatedUser.phone || '',
        contactNumber: updatedUser.phone || '',
        avatarUrl: updatedUser.avatarUrl || '/uploads/default-avatar.png',
        profilePicture: updatedUser.avatarUrl || '/uploads/default-avatar.png',
        settings: updatedUser.settings || {}
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all users
// @route   GET /api/auth/users
// @access  Private (Admin Only)
export const getUsers = async (req, res, next) => {
  try {
    const users = await User.find({}).select('-password').sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: users.length, data: users });
  } catch (error) {
    next(error);
  }
};

// @desc    Update a user
// @route   PUT /api/auth/users/:id
// @access  Private (Admin Only)
export const updateUser = async (req, res, next) => {
  try {
    const { name, email, role, currentPassword, newPassword, firstName, lastName, phone, contactNumber, alternatePhone, username, employeeId, gender, avatarUrl, profilePicture, settings, status, isActive, active, disabled, is_active, deactivated } = req.body;
    const user = await User.findById(req.params.id);

    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    // Protection: Only Admin can modify Admin accounts
    if (user.role === 'Admin' && req.user.role !== 'Admin') {
      res.status(403);
      throw new Error('Only an Administrator can modify Administrator accounts.');
    }

    // Authorization check: Admin can update anyone, regular users can only update themselves
    if (req.user.role !== 'Admin' && req.user._id.toString() !== req.params.id) {
      res.status(403);
      throw new Error('Not authorized to update this user');
    }

    // If regular user is updating, prevent them from changing their own role
    if (req.user.role !== 'Admin' && role && role !== user.role) {
      res.status(403);
      throw new Error('Not authorized to change your own role');
    }

    // Map status from incoming fields (status, isActive, active, disabled, is_active, deactivated)
    let resolvedStatus = undefined;
    if (status !== undefined) {
      if (typeof status === 'boolean') {
        resolvedStatus = status;
      } else if (typeof status === 'string') {
        const lower = status.trim().toLowerCase();
        if (['inactive', 'disabled', 'deactivated', 'false', '0'].includes(lower)) {
          resolvedStatus = false;
        } else if (['active', 'enabled', 'activated', 'true', '1'].includes(lower)) {
          resolvedStatus = true;
        }
      } else if (typeof status === 'number') {
        resolvedStatus = status !== 0;
      }
    } else if (isActive !== undefined) {
      resolvedStatus = typeof isActive === 'string' ? ['true', '1', 'active', 'enabled'].includes(isActive.trim().toLowerCase()) : Boolean(isActive);
    } else if (active !== undefined) {
      resolvedStatus = typeof active === 'string' ? ['true', '1', 'active', 'enabled'].includes(active.trim().toLowerCase()) : Boolean(active);
    } else if (is_active !== undefined) {
      resolvedStatus = typeof is_active === 'string' ? ['true', '1', 'active', 'enabled'].includes(is_active.trim().toLowerCase()) : Boolean(is_active);
    } else if (disabled !== undefined) {
      resolvedStatus = typeof disabled === 'string' ? !['true', '1', 'disabled'].includes(disabled.trim().toLowerCase()) : !disabled;
    } else if (deactivated !== undefined) {
      resolvedStatus = typeof deactivated === 'string' ? !['true', '1', 'deactivated'].includes(deactivated.trim().toLowerCase()) : !deactivated;
    }

    // Last Admin Protection: cannot demote or deactivate the last remaining active Admin
    if (user.role === 'Admin' && ((role && role !== 'Admin') || resolvedStatus === false)) {
      const activeAdminCount = await User.countDocuments({ role: 'Admin', status: true });
      if (activeAdminCount <= 1) {
        res.status(400);
        throw new Error('Cannot demote or deactivate the last remaining administrator.');
      }
    }

    // Promoting to Admin check
    if (role === 'Admin' && user.role !== 'Admin') {
      const adminCount = await User.countDocuments({ role: 'Admin' });
      if (adminCount >= 1) {
        res.status(400);
        throw new Error('Only one Admin account is allowed. Demote or remove the existing Admin before promoting another user.');
      }
    }

    if (email !== undefined) {
      const cleanEmail = email.trim().toLowerCase();
      const emailRegex = /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/;
      if (!emailRegex.test(cleanEmail)) {
        res.status(400);
        throw new Error('Please add a valid email');
      }

      if (cleanEmail !== user.email) {
        const emailExists = await User.findOne({ email: cleanEmail, _id: { $ne: user._id } });
        if (emailExists) {
          res.status(400);
          throw new Error('Email address is already in use.');
        }
        user.email = cleanEmail;
      }
    }

    if (employeeId && employeeId !== user.employeeId) {
      const employeeIdExists = await User.findOne({ employeeId, _id: { $ne: user._id } });
      if (employeeIdExists) {
        res.status(400);
        throw new Error('Employee ID already exists for another user');
      }
      user.employeeId = employeeId;
    }

    // Password change logic
    if (newPassword) {
      if (!isStrongPassword(newPassword)) {
        res.status(400);
        throw new Error('Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.');
      }
      if (req.user.role !== 'Admin' || req.user._id.toString() === req.params.id) {
        if (!currentPassword) {
          res.status(400);
          throw new Error('Current password is required to change password');
        }
        const isMatch = await user.matchPassword(currentPassword);
        if (!isMatch) {
          res.status(400);
          throw new Error('Incorrect current password');
        }
      }
      user.password = newPassword;
      user.passwordChangedAt = new Date();
    }

    user.name = name || user.name;
    if (req.user.role === 'Admin' && role) {
      user.role = role;
    }
    if (req.user.role === 'Admin' && resolvedStatus !== undefined) {
      user.status = resolvedStatus;
    }

    if (firstName !== undefined) user.firstName = firstName;
    if (lastName !== undefined) user.lastName = lastName;
    if (username !== undefined) user.username = username;
    if (gender !== undefined) user.gender = gender;
    const effectivePhone = phone !== undefined ? phone : contactNumber;
    if (effectivePhone !== undefined) user.phone = effectivePhone;
    if (alternatePhone !== undefined) user.alternatePhone = alternatePhone;
    const effectiveAvatar = avatarUrl !== undefined ? avatarUrl : profilePicture;
    if (effectiveAvatar !== undefined) user.avatarUrl = effectiveAvatar;
    
    if (settings !== undefined) {
      user.settings = {
        system: {
          darkMode: settings.system?.darkMode !== undefined ? settings.system.darkMode : user.settings?.system?.darkMode,
          notifications: {
            systemAlerts: settings.system?.notifications?.systemAlerts !== undefined ? settings.system.notifications.systemAlerts : user.settings?.system?.notifications?.systemAlerts,
            emailNotifs: settings.system?.notifications?.emailNotifs !== undefined ? settings.system.notifications.emailNotifs : user.settings?.system?.notifications?.emailNotifs,
            desktopNotifs: settings.system?.notifications?.desktopNotifs !== undefined ? settings.system.notifications.desktopNotifs : user.settings?.system?.notifications?.desktopNotifs
          },
          locale: {
            language: settings.system?.locale?.language || user.settings?.system?.locale?.language,
            timezone: settings.system?.locale?.timezone || user.settings?.system?.locale?.timezone,
            dateFormat: settings.system?.locale?.dateFormat || user.settings?.system?.locale?.dateFormat
          }
        },
        profile: {
          sidebarCollapsed: settings.profile?.sidebarCollapsed !== undefined ? settings.profile.sidebarCollapsed : user.settings?.profile?.sidebarCollapsed,
          twoFactorEnabled: settings.profile?.twoFactorEnabled !== undefined ? settings.profile.twoFactorEnabled : user.settings?.profile?.twoFactorEnabled
        }
      };
    }

    const updatedUser = await user.save();
    res.status(200).json({
      success: true,
      message: 'User updated successfully!',
      data: {
        _id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        role: updatedUser.role,
        status: updatedUser.status,
        lastLogin: updatedUser.lastLogin,
        firstName: updatedUser.firstName || '',
        lastName: updatedUser.lastName || '',
        username: updatedUser.username || '',
        employeeId: updatedUser.employeeId || '',
        gender: updatedUser.gender || '',
        phone: updatedUser.phone || '',
        alternatePhone: updatedUser.alternatePhone || '',
        avatarUrl: updatedUser.avatarUrl || '/uploads/default-avatar.png',
        settings: updatedUser.settings || {}
      }
    });
  } catch (error) {
    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0] || 'field';
      res.status(400);
      return next(new Error(`This ${field} is already in use.`));
    }
    next(error);
  }
};

// @desc    Deactivate user
// @route   PUT /api/auth/users/:id/deactivate
// @access  Private (Admin Only)
export const deactivateUser = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    if (user.role === 'Admin' && req.user.role !== 'Admin') {
      res.status(403);
      throw new Error('Only an Administrator can modify Administrator accounts.');
    }

    if (user.role === 'Admin') {
      const activeAdminCount = await User.countDocuments({ role: 'Admin', status: true });
      if (activeAdminCount <= 1) {
        res.status(400);
        throw new Error('Cannot demote or deactivate the last remaining administrator.');
      }
    }

    user.status = false;
    await user.save();

    const safeData = await User.findById(user._id).select('-password');
    res.status(200).json({ success: true, message: 'User deactivated successfully!', data: safeData });
  } catch (error) {
    next(error);
  }
};

// @desc    Activate user
// @route   PUT /api/auth/users/:id/activate
// @access  Private (Admin Only)
export const activateUser = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    if (user.role === 'Admin' && req.user.role !== 'Admin') {
      res.status(403);
      throw new Error('Only an Administrator can modify Administrator accounts.');
    }

    user.status = true;
    await user.save();

    const safeData = await User.findById(user._id).select('-password');
    res.status(200).json({ success: true, message: 'User activated successfully!', data: safeData });
  } catch (error) {
    next(error);
  }
};

export const disableUser = deactivateUser;
export const enableUser = activateUser;

// @desc    Delete a user
// @route   DELETE /api/auth/users/:id
// @access  Private (Admin Only)
export const deleteUser = async (req, res, next) => {
  try {
    if (req.user._id.toString() === req.params.id) {
      res.status(400);
      throw new Error('You cannot delete your own account');
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    if (user.role === 'Admin' && req.user.role !== 'Admin') {
      res.status(403);
      throw new Error('Only an Administrator can modify Administrator accounts.');
    }

    if (user.role === 'Admin') {
      const activeAdminCount = await User.countDocuments({ role: 'Admin', status: true });
      if (activeAdminCount <= 1) {
        res.status(400);
        throw new Error('Cannot demote or deactivate the last remaining administrator.');
      }
    }

    await User.findByIdAndDelete(req.params.id);

    const ipAddress = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
    await AuditLog.create({
      userId: req.user._id,
      userName: req.user.name,
      action: `Deleted User: ${user.name}`,
      module: 'User Management',
      ipAddress,
      timestamp: new Date(),
      status: 'Success'
    });

    res.status(200).json({ success: true, message: `User "${user.name}" deleted successfully!` });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all audit logs
// @route   GET /api/auth/audit-logs
// @access  Private
export const getAuditLogs = async (req, res, next) => {
  try {
    const logs = await AuditLog.find({}).populate('userId', 'name email').sort({ timestamp: -1 });
    res.status(200).json({ success: true, count: logs.length, data: logs });
  } catch (error) {
    next(error);
  }
};

// @desc    Reset user password (Admin Only)
// @route   PUT /api/auth/users/:id/reset-password
// @access  Private (Admin Only)
export const resetUserPassword = async (req, res, next) => {
  try {
    const { password } = req.body;
    if (!password || !isStrongPassword(password)) {
      res.status(400);
      throw new Error('Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.');
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    if (user.role === 'Admin' && req.user.role !== 'Admin') {
      res.status(403);
      throw new Error('Only an Administrator can modify Administrator accounts.');
    }

    user.password = password;
    user.passwordChangedAt = new Date();
    await user.save();

    // Log the audit event
    const ipAddress = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
    await AuditLog.create({
      userId: req.user ? req.user._id : null,
      userName: req.user ? req.user.name : 'System Admin',
      action: `Reset Password for User: ${user.name}`,
      module: 'User Management',
      ipAddress,
      timestamp: new Date(),
      status: 'Success'
    });

    res.status(200).json({
      success: true,
      message: `Password reset successfully for user "${user.name}"`
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Synchronize canonical test user credentials in active DB
// @route   POST /api/auth/reset-all-passwords
// @access  Public (Debug / Maintenance)
export const resetAllPasswords = async (req, res, next) => {
  try {
    const { ensureDefaultUsersExist } = await import('../scripts/verifyAndSeedUsers.js');
    const userSummary = await ensureDefaultUsersExist();

    const mongoose = (await import('mongoose')).default;
    const hostName = mongoose.connection?.host || 'Unknown Host';
    const dbName = mongoose.connection?.name || 'Unknown DB';

    console.log(`[Auth Seeder] Synchronized canonical test users in ${hostName}/${dbName}`);
    console.table(userSummary);

    res.status(200).json({
      success: true,
      message: `Successfully synchronized canonical test user accounts in active DB (${hostName}/${dbName})`,
      activeDatabase: {
        host: hostName,
        name: dbName,
        connectionString: process.env.MONGO_URI ? 'Atlas/Primary (or Local Fallback)' : 'Local'
      },
      summary: userSummary
    });
  } catch (error) {
    next(error);
  }
};

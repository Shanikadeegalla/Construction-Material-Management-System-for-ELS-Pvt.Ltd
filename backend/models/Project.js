import mongoose from 'mongoose';

const projectSchema = new mongoose.Schema({
  projectId: {
    type: String,
    required: true,
    unique: true
  },
  projectName: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  clientName: {
    type: String,
    required: true
  },
  location: {
    type: String,
    required: true
  },
  startDate: {
    type: Date,
    required: true
  },
  expectedEndDate: {
    type: Date,
    required: true
  },
  budget: {
    type: Number,
    required: true,
    min: 1,
    max: 10000000000,
    validate: {
      validator: (v) => Number.isFinite(v) && Math.round(v * 100) / 100 === v,
      message: 'Budget must be a finite number between 1 and 10,000,000,000 with at most 2 decimal places'
    }
  },
  description: {
    type: String
  },
  drawings: [{
    fileName: { type: String },
    filePath: { type: String },
    uploadedAt: { type: Date, default: Date.now }
  }],
  specifications: [{
    fileName: { type: String },
    filePath: { type: String },
    uploadedAt: { type: Date, default: Date.now }
  }],
  status: {
    type: String,
    enum: ['Planning', 'Active', 'On Hold', 'OnHold', 'Completed'],
    default: 'Planning'
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  }
}, { timestamps: true });

export default mongoose.model('Project', projectSchema);

import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IKnownDevice {
  ip: string;
  country?: string;
  userAgent?: string;
  lastSeen: Date;
}

export interface ISocials {
  github?: string;
  x?: string;
  linkedin?: string;
  instagram?: string;
  youtube?: string;
}

export interface ICustomLink {
  label: string;
  url: string;
}

export interface IShowcaseProject {
  projectId: string;
  order: number;
}

export interface IProfile extends Document {
  auth0Id?: string;
  name: string;
  email: string;
  avatar?: string;
  banner?: string;
  phoneNumber?: string;
  username?: string;
  profileVisibility?: 'public' | 'private';
  bio?: string;
  location?: string;
  socials?: ISocials;
  customLinks?: ICustomLink[];
  showcaseProjects?: IShowcaseProject[];
  role: string;
  plan?: mongoose.Types.ObjectId;
  knownDevices?: IKnownDevice[];
  deletedAt?: Date;
  referredByMember?: mongoose.Types.ObjectId;
  referralFirstSubscription?: string;
  welcomeEmail?: {
    eligible: boolean;
    queuedAt?: Date;
    nextAttemptAt?: Date;
  };
}

const SocialsSchema = new Schema({
  github: { type: String },
  x: { type: String },
  linkedin: { type: String },
  instagram: { type: String },
  youtube: { type: String },
}, { _id: false });

const CustomLinkSchema = new Schema({
  label: { type: String, required: true },
  url: { type: String, required: true },
}, { _id: false });

const ShowcaseProjectSchema = new Schema({
  projectId: { type: String, required: true },
  order: { type: Number, required: true },
}, { _id: false });

const ProfileSchema = new Schema(
  {
    auth0Id: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    avatar: {
      type: String,
    },
    banner: {
      type: String,
    },
    phoneNumber: {
      type: String,
      unique: true,
      sparse: true,
    },
    username: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    profileVisibility: {
      type: String,
      enum: ['public', 'private'],
      default: 'private',
    },
    bio: {
      type: String,
      maxlength: 500,
    },
    location: {
      type: String,
      maxlength: 100,
    },
    socials: {
      type: SocialsSchema,
      default: {},
    },
    customLinks: {
      type: [CustomLinkSchema],
      default: [],
    },
    showcaseProjects: {
      type: [ShowcaseProjectSchema],
      default: [],
    },
    role: {
      type: String,
      default: 'user',
    },
    plan: {
      type: Schema.Types.ObjectId,
      ref: 'Plan',
    },
    knownDevices: [{
      ip: String,
      country: String,
      userAgent: String,
      lastSeen: { type: Date, default: Date.now }
    }],
    referredByMember: { type: Schema.Types.ObjectId, immutable: true, select: false },
    referralFirstSubscription: { type: String, select: false },
    welcomeEmail: {
      type: new Schema({
        eligible: Boolean,
        queuedAt: Date,
        nextAttemptAt: Date,
      }, { _id: false }),
      select: false,
    },
    deletedAt: { type: Date, default: null, index: true }
  },
  {
    timestamps: true,
    toJSON: { transform: (_doc, result) => { delete result.welcomeEmail; delete result.referredByMember; delete result.referralFirstSubscription; } },
  }
);

ProfileSchema.index({ 'welcomeEmail.nextAttemptAt': 1 }, { sparse: true });

export const Profile: Model<IProfile> =
  mongoose.models.Profile || mongoose.model<IProfile>('Profile', ProfileSchema);

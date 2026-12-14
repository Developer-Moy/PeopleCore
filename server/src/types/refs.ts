import type { Types } from 'mongoose';

/** Shapes of populated references, for `.populate<{ field: ... }>()`. */
export interface PersonRef {
  _id: Types.ObjectId;
  firstName: string;
  lastName: string;
  employeeId: string;
  designation?: string | null;
  status?: string | null;
  email?: string;
}

export interface NamedRef {
  _id: Types.ObjectId;
  name: string;
  code?: string;
}

export interface TitledRef {
  _id: Types.ObjectId;
  title: string;
  department?: Types.ObjectId | null;
}

export const fullName = (p: { firstName: string; lastName: string } | null | undefined): string => (p ? `${p.firstName} ${p.lastName}` : '');

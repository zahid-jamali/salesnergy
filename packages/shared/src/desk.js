import { z } from 'zod';

export const deskEntryKind = z.enum(['tasks', 'notes', 'events', 'holidays', 'announcements']);
export const deskPriority = z.enum(['low', 'normal', 'high']);
export const deskFlags = {
  tasks: 'deskTasks',
  notes: 'deskNotes',
  events: 'deskCalendar',
  holidays: 'deskCalendar',
  announcements: 'deskAnnouncements',
  files: 'deskFiles',
  calculator: 'deskCalculator',
};
export const deskFileModule = 'desk_shared';

const text = {
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().max(8000).default(''),
};
const day = z.iso.date().refine((value) => value >= '0001-01-01', 'Choose a valid date.');

export const deskEntrySchemas = {
  tasks: z
    .object({
      ...text,
      day: day.nullish(),
      reminderDay: day.nullish(),
      priority: deskPriority.default('normal'),
      done: z.boolean().default(false),
      dealId: z.uuid().nullish(),
    })
    .refine((task) => !task.reminderDay || (task.day && task.reminderDay <= task.day), {
      path: ['reminderDay'],
      message: 'Choose a reminder on or before the due date.',
    }),
  notes: z.object(text),
  events: z.object({ ...text, day }),
  holidays: z.object({ ...text, day }),
  announcements: z.object(text),
};

export const deskRangeSchema = z.object({ from: day, to: day }).refine(
  ({ from, to }) => {
    const days = (Date.parse(to) - Date.parse(from)) / 86400000;
    return days >= 0 && days < 62;
  },
  { path: ['to'], message: 'Choose a date range of up to 62 days.' },
);

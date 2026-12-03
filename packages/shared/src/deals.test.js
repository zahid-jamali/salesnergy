import { describe, expect, it } from 'vitest';
import {
  createActivitySchema,
  createDealSchema,
  DEFAULT_PIPELINE_STAGES,
  moveDealStageSchema,
  pipelineStagesSchema,
  stagesFromNames,
  updateDealSchema,
} from './deals.js';

const customerId = '0f5d1c1e-8a4e-4c55-9c5a-1a2b3c4d5e6f';

describe('stagesFromNames', () => {
  it('uses the defaults when the wizard gave no names', () => {
    expect(stagesFromNames(undefined)).toEqual(DEFAULT_PIPELINE_STAGES);
  });

  it('turns Won and Lost into closing stages and adds them when missing', () => {
    const s = stagesFromNames(['Lead', 'won', 'Proposal']);
    expect(s.map((x) => [x.name, x.kind])).toEqual([
      ['Lead', 'open'],
      ['Proposal', 'open'],
      ['won', 'won'],
      ['Lost', 'lost'],
    ]);
    expect(s[0].probability).toBeLessThan(s[1].probability);
  });

  it('drops blanks and repeats', () => {
    expect(stagesFromNames([' ', 'A', 'A']).map((x) => x.name)).toEqual(['A', 'Won', 'Lost']);
  });
});

describe('stage list', () => {
  const ok = [
    { name: 'New', kind: 'open', probability: 10 },
    { name: 'Won', kind: 'won', probability: 100 },
    { name: 'Lost', kind: 'lost', probability: 0 },
  ];
  it('needs exactly one Won, one Lost and an open stage, with different names', () => {
    expect(pipelineStagesSchema.safeParse({ stages: ok }).success).toBe(true);
    const twoWon = [...ok, { name: 'Won again', kind: 'won', probability: 100 }];
    expect(pipelineStagesSchema.safeParse({ stages: twoWon }).success).toBe(false);
    const same = [...ok, { name: 'new', kind: 'open', probability: 20 }];
    expect(pipelineStagesSchema.safeParse({ stages: same }).success).toBe(false);
  });
});

describe('deal schemas', () => {
  it('keeps the value as exact text and blanks as null', () => {
    const v = createDealSchema.parse({
      title: 'Core switches',
      customerId,
      value: '1,250,000.50',
      contactId: '',
      expectedCloseDate: '',
    });
    expect(v).toMatchObject({ value: '1250000.50', contactId: null, expectedCloseDate: null });
    expect(createDealSchema.safeParse({ title: 'X', customerId, value: 1500 }).success).toBe(false);
    expect(
      createDealSchema.safeParse({ title: 'X', customerId, expectedCloseDate: '31/12/2026' })
        .success,
    ).toBe(false);
  });

  it('leaves out fields that were not sent in an update', () => {
    expect(updateDealSchema.parse({ version: 1, title: 'A' })).toEqual({ version: 1, title: 'A' });
    expect(updateDealSchema.safeParse({ version: 1 }).success).toBe(false);
  });

  it('checks the lost reason length when given', () => {
    const id = customerId;
    expect(
      moveDealStageSchema.safeParse({ stageId: id, version: 1, lostReason: 'no' }).success,
    ).toBe(false);
    expect(moveDealStageSchema.safeParse({ stageId: id, version: 1 }).success).toBe(true);
  });

  it('allows a due time only on tasks', () => {
    const due = '2026-12-31T10:00:00+05:00';
    expect(createActivitySchema.safeParse({ type: 'task', body: 'Call', dueAt: due }).success).toBe(
      true,
    );
    expect(createActivitySchema.safeParse({ type: 'note', body: 'Hi', dueAt: due }).success).toBe(
      false,
    );
    expect(createActivitySchema.safeParse({ type: 'created', body: 'x' }).success).toBe(false);
  });
});

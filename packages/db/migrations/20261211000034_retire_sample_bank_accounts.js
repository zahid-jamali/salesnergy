const samples = [
  ['Meezan Bank Limited', '01020304050607', 'PK36MEZN0001020304050607', '0102'],
  ['Habib Bank Limited (HBL)', '12345678901234', 'PK64HABB0012345678901234', '0541'],
];

export async function up(knex) {
  for (const [bank_name, account_number, iban, branch_code] of samples) {
    await knex('platform_bank_accounts')
      .where({
        bank_name,
        account_number,
        iban,
        branch_code,
        account_title: 'Salesnergy Technologies (Pvt) Ltd',
        status: 'active',
      })
      .update({ status: 'inactive', updated_at: knex.fn.now() });
  }
}

export async function down() {
  // Retired sample payment instructions should stay inactive on rollback.
}

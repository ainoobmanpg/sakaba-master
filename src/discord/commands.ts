import { ChannelType, SlashCommandBuilder } from "discord.js";

export const commandBuilders = [
  new SlashCommandBuilder().setName("balance").setDescription("自分の残高を確認します"),
  new SlashCommandBuilder()
    .setName("bank")
    .setDescription("銀行残高、預入、引出を行います")
    .addSubcommand((subcommand) => subcommand.setName("balance").setDescription("銀行残高を確認します"))
    .addSubcommand((subcommand) =>
      subcommand
        .setName("deposit")
        .setDescription("財布から銀行へ預け入れます")
        .addIntegerOption((option) => option.setName("amount").setDescription("金額").setRequired(true).setMinValue(1))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("withdraw")
        .setDescription("銀行から財布へ引き出します")
        .addIntegerOption((option) => option.setName("amount").setDescription("金額").setRequired(true).setMinValue(1))
    ),
  new SlashCommandBuilder()
    .setName("pay")
    .setDescription("メンバーへ送金します")
    .addUserOption((option) => option.setName("user").setDescription("送金先").setRequired(true))
    .addIntegerOption((option) => option.setName("amount").setDescription("金額").setRequired(true).setMinValue(1))
    .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(false)),
  new SlashCommandBuilder().setName("history").setDescription("自分の取引履歴を確認します"),
  new SlashCommandBuilder()
    .setName("vc-rent")
    .setDescription("レンタルVCを作成します")
    .addStringOption((option) => option.setName("name").setDescription("VC名").setRequired(true).setMaxLength(80)),
  new SlashCommandBuilder()
    .setName("vc-extend")
    .setDescription("レンタルVCを延長します")
    .addIntegerOption((option) => option.setName("id").setDescription("レンタルVC ID").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName("vc-delete")
    .setDescription("自分のレンタルVCを削除します")
    .addIntegerOption((option) => option.setName("id").setDescription("レンタルVC ID").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName("admin-balance")
    .setDescription("管理者用の残高操作です")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("grant")
        .setDescription("残高を付与します")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
        .addStringOption((option) =>
          option
            .setName("account")
            .setDescription("対象口座")
            .setRequired(true)
            .addChoices({ name: "財布", value: "wallet" }, { name: "銀行", value: "bank" })
        )
        .addIntegerOption((option) => option.setName("amount").setDescription("金額").setRequired(true).setMinValue(1))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("deduct")
        .setDescription("残高を減算します")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
        .addStringOption((option) =>
          option
            .setName("account")
            .setDescription("対象口座")
            .setRequired(true)
            .addChoices({ name: "財布", value: "wallet" }, { name: "銀行", value: "bank" })
        )
        .addIntegerOption((option) => option.setName("amount").setDescription("金額").setRequired(true).setMinValue(1))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("set")
        .setDescription("残高を上書きします")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
        .addStringOption((option) =>
          option
            .setName("account")
            .setDescription("対象口座")
            .setRequired(true)
            .addChoices({ name: "財布", value: "wallet" }, { name: "銀行", value: "bank" })
        )
        .addIntegerOption((option) => option.setName("amount").setDescription("金額").setRequired(true).setMinValue(0))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    ),
  new SlashCommandBuilder()
    .setName("admin-freeze")
    .setDescription("管理者用の凍結操作です")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("freeze")
        .setDescription("凍結します")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
        .addStringOption((option) =>
          option
            .setName("target")
            .setDescription("対象")
            .setRequired(true)
            .addChoices({ name: "財布", value: "wallet" }, { name: "銀行", value: "bank" }, { name: "全体", value: "all" })
        )
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("unfreeze")
        .setDescription("凍結解除します")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
        .addStringOption((option) =>
          option
            .setName("target")
            .setDescription("対象")
            .setRequired(true)
            .addChoices({ name: "財布", value: "wallet" }, { name: "銀行", value: "bank" }, { name: "全体", value: "all" })
        )
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("status")
        .setDescription("凍結状態を確認します")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
    ),
  new SlashCommandBuilder()
    .setName("admin-history")
    .setDescription("管理者用の履歴検索です")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("transactions")
        .setDescription("取引履歴を検索します")
        .addUserOption((option) => option.setName("user").setDescription("対象者").setRequired(true))
        .addIntegerOption((option) => option.setName("limit").setDescription("表示件数").setRequired(false).setMinValue(1).setMaxValue(20))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("audit")
        .setDescription("管理者操作ログを検索します")
        .addUserOption((option) => option.setName("user").setDescription("対象者または操作者").setRequired(false))
        .addIntegerOption((option) => option.setName("limit").setDescription("表示件数").setRequired(false).setMinValue(1).setMaxValue(20))
    ),
  new SlashCommandBuilder()
    .setName("admin-vc")
    .setDescription("管理者用のレンタルVC操作です")
    .addSubcommand((subcommand) => subcommand.setName("list").setDescription("レンタルVC一覧を表示します"))
    .addSubcommand((subcommand) =>
      subcommand
        .setName("show")
        .setDescription("レンタルVCの状態を表示します")
        .addIntegerOption((option) => option.setName("id").setDescription("レンタルVC ID").setRequired(true).setMinValue(1))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("delete")
        .setDescription("レンタルVCを削除扱いにします")
        .addIntegerOption((option) => option.setName("id").setDescription("レンタルVC ID").setRequired(true).setMinValue(1))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("extend")
        .setDescription("レンタルVCを延長します")
        .addIntegerOption((option) => option.setName("id").setDescription("レンタルVC ID").setRequired(true).setMinValue(1))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("owner")
        .setDescription("レンタルVCの所有者を変更します")
        .addIntegerOption((option) => option.setName("id").setDescription("レンタルVC ID").setRequired(true).setMinValue(1))
        .addUserOption((option) => option.setName("user").setDescription("新しい所有者").setRequired(true))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("settings")
        .setDescription("レンタルVC設定を更新します")
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
        .addIntegerOption((option) => option.setName("price").setDescription("作成価格").setRequired(false).setMinValue(0))
        .addIntegerOption((option) => option.setName("duration").setDescription("作成時の分数").setRequired(false).setMinValue(1))
        .addIntegerOption((option) => option.setName("extend-price").setDescription("延長価格").setRequired(false).setMinValue(0))
        .addIntegerOption((option) => option.setName("extend-duration").setDescription("延長分数").setRequired(false).setMinValue(1))
        .addIntegerOption((option) => option.setName("empty-delete").setDescription("無人削除までの分数").setRequired(false).setMinValue(0))
        .addChannelOption((option) =>
          option
            .setName("category")
            .setDescription("作成先カテゴリ")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildCategory)
        )
    )
    .addSubcommand((subcommand) => subcommand.setName("settings-show").setDescription("レンタルVC設定を確認します"))
    .addSubcommand((subcommand) =>
      subcommand
        .setName("settings-clear")
        .setDescription("レンタルVC設定の一部を解除します")
        .addStringOption((option) =>
          option
            .setName("field")
            .setDescription("解除する設定")
            .setRequired(true)
            .addChoices({ name: "作成カテゴリ", value: "category" })
        )
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    ),
  new SlashCommandBuilder()
    .setName("admin-reward")
    .setDescription("VC報酬設定を確認・更新します")
    .addSubcommand((subcommand) => subcommand.setName("show").setDescription("VC報酬設定を表示します"))
    .addSubcommand((subcommand) =>
      subcommand
        .setName("set")
        .setDescription("VC報酬設定を更新します")
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
        .addIntegerOption((option) => option.setName("interval").setDescription("間隔分").setRequired(false).setMinValue(1))
        .addIntegerOption((option) => option.setName("amount").setDescription("報酬額").setRequired(false).setMinValue(0))
        .addIntegerOption((option) => option.setName("daily-cap").setDescription("日次上限").setRequired(false).setMinValue(0))
        .addChannelOption((option) =>
          option
            .setName("eligible-vc1")
            .setDescription("対象VC1")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
        .addChannelOption((option) =>
          option
            .setName("eligible-vc2")
            .setDescription("対象VC2")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
        .addChannelOption((option) =>
          option
            .setName("eligible-vc3")
            .setDescription("対象VC3")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
        .addChannelOption((option) =>
          option
            .setName("excluded-vc1")
            .setDescription("除外VC1")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
        .addChannelOption((option) =>
          option
            .setName("excluded-vc2")
            .setDescription("除外VC2")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
        .addChannelOption((option) =>
          option
            .setName("excluded-vc3")
            .setDescription("除外VC3")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
        .addRoleOption((option) => option.setName("eligible-role1").setDescription("対象ロール1").setRequired(false))
        .addRoleOption((option) => option.setName("eligible-role2").setDescription("対象ロール2").setRequired(false))
        .addRoleOption((option) => option.setName("eligible-role3").setDescription("対象ロール3").setRequired(false))
        .addRoleOption((option) => option.setName("excluded-role1").setDescription("除外ロール1").setRequired(false))
        .addRoleOption((option) => option.setName("excluded-role2").setDescription("除外ロール2").setRequired(false))
        .addRoleOption((option) => option.setName("excluded-role3").setDescription("除外ロール3").setRequired(false))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("clear")
        .setDescription("VC報酬の対象/除外設定を空に戻します")
        .addStringOption((option) =>
          option
            .setName("field")
            .setDescription("解除する設定")
            .setRequired(true)
            .addChoices(
              { name: "対象VC", value: "eligible-vcs" },
              { name: "除外VC", value: "excluded-vcs" },
              { name: "対象ロール", value: "eligible-roles" },
              { name: "除外ロール", value: "excluded-roles" }
            )
        )
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    ),
  new SlashCommandBuilder()
    .setName("admin-maintenance")
    .setDescription("管理者用のメンテナンス処理です")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("run")
        .setDescription("期限切れVC削除とVC報酬チェックを手動実行します")
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    ),
  new SlashCommandBuilder()
    .setName("admin-config")
    .setDescription("Bot設定を確認します")
    .addSubcommand((subcommand) => subcommand.setName("show").setDescription("設定を表示します"))
    .addSubcommand((subcommand) =>
      subcommand
        .setName("currency")
        .setDescription("通貨名を変更します")
        .addStringOption((option) => option.setName("name").setDescription("通貨名").setRequired(true))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("log-channel")
        .setDescription("ログチャンネルを変更します")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("ログチャンネル")
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("admin-roles")
        .setDescription("管理者ロールを選択式で変更します")
        .addRoleOption((option) => option.setName("role1").setDescription("管理者ロール1").setRequired(true))
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
        .addRoleOption((option) => option.setName("role2").setDescription("管理者ロール2").setRequired(false))
        .addRoleOption((option) => option.setName("role3").setDescription("管理者ロール3").setRequired(false))
        .addRoleOption((option) => option.setName("role4").setDescription("管理者ロール4").setRequired(false))
        .addRoleOption((option) => option.setName("role5").setDescription("管理者ロール5").setRequired(false))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("admin-roles-clear")
        .setDescription("管理者ロール設定を空に戻します")
        .addStringOption((option) => option.setName("reason").setDescription("理由").setRequired(true))
    )
];

export const applicationCommands = commandBuilders.map((builder) => builder.toJSON());

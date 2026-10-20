#:package Microsoft.Data.SqlClient@7.0.0
#:property NuGetAudit=false
#:property Nullable=enable
// The harness's SQL client: a .NET file-based app (dotnet run --file kfb-sql.cs, .NET 10 SDK) run by
// src/platform/sql/client.ts. It exists because Node has no SQL Server driver without a dependency and the POC's
// System.Data.SqlClient came with pwsh. Microsoft.Data.SqlClient 7.0.0 is the version Kentico 31.8.4 restores, so a
// machine that has provisioned a workspace has it in its NuGet cache.
//
// Input (environment, so nothing reaches a process list or a log):
//   KFB_SQL_CONNECTION  ADO.NET connection string
//   KFB_SQL_QUERY_FILE  file holding one T-SQL batch
//   KFB_SQL_OUT_FILE    where the result is written: {"recordsAffected": n, "rows": [{column: value}]}
//   KFB_SQL_TIMEOUT     command timeout in seconds (default 300)
// Exit 0 on success; 1 with the SQL error on stderr otherwise.
using System.Text.Json;
using Microsoft.Data.SqlClient;

try
{
    var connectionString = Environment.GetEnvironmentVariable("KFB_SQL_CONNECTION") ?? throw new InvalidOperationException("KFB_SQL_CONNECTION is not set.");
    var queryFile = Environment.GetEnvironmentVariable("KFB_SQL_QUERY_FILE") ?? throw new InvalidOperationException("KFB_SQL_QUERY_FILE is not set.");
    var outFile = Environment.GetEnvironmentVariable("KFB_SQL_OUT_FILE") ?? throw new InvalidOperationException("KFB_SQL_OUT_FILE is not set.");
    var timeout = int.TryParse(Environment.GetEnvironmentVariable("KFB_SQL_TIMEOUT"), out var seconds) ? seconds : 300;

    using var connection = new SqlConnection(connectionString);
    connection.Open();
    using var command = connection.CreateCommand();
    command.CommandText = File.ReadAllText(queryFile);
    command.CommandTimeout = timeout;

    // Utf8JsonWriter, not JsonSerializer: a file-based app is trimmed for AOT, which disables reflection serialization.
    using var output = File.Create(outFile);
    using var json = new Utf8JsonWriter(output);
    json.WriteStartObject();
    json.WriteStartArray("rows");
    using (var reader = command.ExecuteReader())
    {
        do
        {
            while (reader.Read())
            {
                json.WriteStartObject();
                for (var index = 0; index < reader.FieldCount; index++)
                {
                    json.WritePropertyName(reader.GetName(index));
                    var value = reader.IsDBNull(index) ? null : reader.GetValue(index);
                    switch (value)
                    {
                        case null: json.WriteNullValue(); break;
                        case bool flag: json.WriteBooleanValue(flag); break;
                        case byte or short or int or long: json.WriteNumberValue(Convert.ToInt64(value)); break;
                        case float or double or decimal: json.WriteNumberValue(Convert.ToDouble(value)); break;
                        case DateTime time: json.WriteStringValue(time.ToString("o")); break;
                        case DateTimeOffset time: json.WriteStringValue(time.ToString("o")); break;
                        case byte[] bytes: json.WriteBase64StringValue(bytes); break;
                        default: json.WriteStringValue(value.ToString()); break;
                    }
                }
                json.WriteEndObject();
            }
        } while (reader.NextResult());
        reader.Close();
        json.WriteEndArray();
        json.WriteNumber("recordsAffected", reader.RecordsAffected);
    }
    json.WriteEndObject();
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine(error.Message);
    return 1;
}

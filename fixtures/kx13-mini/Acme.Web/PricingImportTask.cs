using CMS.Scheduler;
using CMS.DocumentEngine;

[assembly: RegisterModule(typeof(Acme.Web.AcmeModule))]

namespace Acme.Web
{
    public class PricingImportTask : ITask
    {
        public string Execute(TaskInfo task) => "";
    }

    public class AcmeModule : Module
    {
        protected override void OnInit()
        {
            DocumentEvents.Insert.After += (s, e) => { };
        }
    }
}
